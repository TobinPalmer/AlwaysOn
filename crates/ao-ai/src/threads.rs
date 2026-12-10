//! Persisted chat threads (`<data>/ai/threads/<id>.json`).
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    /// `user` | `assistant`
    pub role: String,
    pub text: String,
    pub ts: i64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub actions: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Thread {
    pub id: String,
    pub title: String,
    pub created_ms: i64,
    pub updated_ms: i64,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub messages: Vec<Message>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ThreadSummary {
    pub id: String,
    pub title: String,
    pub created_ms: i64,
    pub updated_ms: i64,
    pub messages: usize,
    pub preview: String,
}

pub struct Threads {
    dir: PathBuf,
    lock: Mutex<()>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn summary(t: Thread) -> ThreadSummary {
    let preview = t.messages.last().map(|m| m.text.chars().take(100).collect()).unwrap_or_default();
    ThreadSummary { id: t.id, title: t.title, created_ms: t.created_ms, updated_ms: t.updated_ms, messages: t.messages.len(), preview }
}

impl Threads {
    pub fn new(dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&dir);
        Self { dir, lock: Mutex::new(()) }
    }

    fn path(&self, id: &str) -> Option<PathBuf> {
        valid_id(id).then(|| self.dir.join(format!("{id}.json")))
    }

    pub fn get(&self, id: &str) -> Option<Thread> {
        let _g = self.lock.lock();
        let text = std::fs::read_to_string(self.path(id)?).ok()?;
        serde_json::from_str(&text).ok()
    }

    pub fn create(&self, first_message: &str, model: Option<String>) -> Thread {
        let now = ao_core::now_ms();
        let title: String = first_message.lines().next().unwrap_or("Chat").chars().take(60).collect();
        Thread {
            id: uuid::Uuid::new_v4().to_string(),
            title: if title.trim().is_empty() { "Chat".into() } else { title },
            created_ms: now,
            updated_ms: now,
            model,
            messages: vec![],
        }
    }

    pub fn save(&self, t: &Thread) {
        let _g = self.lock.lock();
        if let (Some(p), Ok(s)) = (self.path(&t.id), serde_json::to_string(t)) {
            let tmp = p.with_extension("json.tmp");
            if std::fs::write(&tmp, s).is_ok() {
                let _ = std::fs::rename(tmp, p);
            }
        }
    }

    pub fn delete(&self, id: &str) -> bool {
        let _g = self.lock.lock();
        self.path(id).map(|p| std::fs::remove_file(p).is_ok()).unwrap_or(false)
    }

    /// Rename / change the model of a thread → its summary.
    pub fn update(&self, id: &str, title: Option<&str>, model: Option<Option<String>>) -> Option<ThreadSummary> {
        let mut t = self.get(id)?;
        if let Some(title) = title {
            let title: String = title.trim().chars().take(120).collect();
            if !title.is_empty() {
                t.title = title;
            }
        }
        if let Some(m) = model {
            t.model = m;
        }
        t.updated_ms = ao_core::now_ms();
        self.save(&t);
        Some(summary(t))
    }

    pub fn list(&self) -> Vec<ThreadSummary> {
        let _g = self.lock.lock();
        let mut out = Vec::new();
        if let Ok(rd) = std::fs::read_dir(&self.dir) {
            for e in rd.flatten() {
                let p = e.path();
                if p.extension().and_then(|x| x.to_str()) != Some("json") {
                    continue;
                }
                if let Some(t) = std::fs::read_to_string(&p).ok().and_then(|s| serde_json::from_str::<Thread>(&s).ok()) {
                    out.push(summary(t));
                }
            }
        }
        out.sort_by_key(|t| std::cmp::Reverse(t.updated_ms));
        out
    }
}
