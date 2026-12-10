//! Persisted chat threads (`<data>/ai/threads/<id>.json`).
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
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
    /// Extra assistant-turn details the app shows on reload: `steps`, `sources`, `followups`,
    /// `widgets`, `memories_used`, `route_reason`.
    #[serde(flatten, default)]
    pub extra: Map<String, Value>,
}

impl Message {
    pub fn new(role: &str, text: impl Into<String>) -> Self {
        Self { role: role.into(), text: text.into(), ts: ao_core::now_ms(), attachments: vec![], actions: vec![], model: None, error: None, extra: Map::new() }
    }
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
    pub pinned: bool,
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
    /// Raw Markdown of the last message (≤ 400 chars).
    pub preview: String,
    pub pinned: bool,
    pub model: Option<String>,
}

/// A search hit: the summary plus the matching message snippet (`null` = title-only match).
#[derive(Debug, Clone, Serialize)]
pub struct SearchHit {
    #[serde(flatten)]
    pub summary: ThreadSummary,
    #[serde(rename = "match")]
    pub hit: Option<MatchSnippet>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MatchSnippet {
    pub text: String,
    pub ts: i64,
}

pub struct Threads {
    dir: PathBuf,
    lock: Mutex<()>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn summary(t: &Thread) -> ThreadSummary {
    let preview = t.messages.last().map(|m| m.text.chars().take(400).collect()).unwrap_or_default();
    ThreadSummary {
        id: t.id.clone(),
        title: t.title.clone(),
        created_ms: t.created_ms,
        updated_ms: t.updated_ms,
        messages: t.messages.len(),
        preview,
        pinned: t.pinned,
        model: t.model.clone(),
    }
}

/// Markdown → flat one-line text for snippets (drops `# * \` | >`, collapses whitespace).
fn plain(s: &str) -> String {
    let cleaned: String = s.chars().filter(|c| !matches!(c, '#' | '*' | '`' | '|' | '>')).collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Lower-cased search terms of a query.
pub fn terms(q: &str) -> Vec<String> {
    q.to_lowercase().split_whitespace().map(str::to_string).collect()
}

/// Match a thread against search terms: every term must appear in one message (newest wins →
/// snippet around the first term) or in the title (→ `Some(None)`). `None` = no match.
pub fn match_thread(t: &Thread, terms: &[String]) -> Option<Option<MatchSnippet>> {
    if terms.is_empty() {
        return None;
    }
    if let Some(m) = t.messages.iter().rev().find(|m| {
        let lc = m.text.to_lowercase();
        terms.iter().all(|w| lc.contains(w.as_str()))
    }) {
        let flat = plain(&m.text);
        let chars: Vec<char> = flat.chars().collect();
        let lc: Vec<char> = flat.to_lowercase().chars().collect();
        let first: Vec<char> = terms[0].chars().collect();
        // char index of the first term (lower-casing can change lengths; fall back to 0)
        let pos = if lc.len() == chars.len() { lc.windows(first.len().max(1)).position(|w| w == first.as_slice()).unwrap_or(0) } else { 0 };
        let start = pos.saturating_sub(40);
        let body: String = chars.iter().skip(start).take(140).collect();
        let text = if start > 0 { format!("…{body}") } else { body };
        return Some(Some(MatchSnippet { text, ts: m.ts }));
    }
    let title = t.title.to_lowercase();
    terms.iter().all(|w| title.contains(w.as_str())).then_some(None)
}

/// First `keep` messages of `src` as a new thread (clamped; `None` = all).
pub fn forked(src: &Thread, keep: Option<usize>, now: i64) -> Thread {
    let keep = keep.unwrap_or(src.messages.len()).min(src.messages.len());
    Thread {
        id: uuid::Uuid::new_v4().to_string(),
        title: src.title.clone(),
        created_ms: now,
        updated_ms: now,
        model: src.model.clone(),
        pinned: false,
        messages: src.messages[..keep].to_vec(),
    }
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
            pinned: false,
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

    /// Rename / change the model / pin a thread → its summary. Pinning doesn't bump `updated_ms`.
    pub fn update(&self, id: &str, title: Option<&str>, model: Option<Option<String>>, pinned: Option<bool>) -> Option<ThreadSummary> {
        let mut t = self.get(id)?;
        let mut touched = false;
        if let Some(title) = title {
            let title: String = title.trim().chars().take(120).collect();
            if !title.is_empty() {
                t.title = title;
                touched = true;
            }
        }
        if let Some(m) = model {
            t.model = m;
            touched = true;
        }
        if let Some(p) = pinned {
            t.pinned = p;
        }
        if touched {
            t.updated_ms = ao_core::now_ms();
        }
        self.save(&t);
        Some(summary(&t))
    }

    /// Set the title without bumping `updated_ms` (AI-generated titles shouldn't reorder the list).
    pub fn set_title_quiet(&self, id: &str, title: &str) -> bool {
        let Some(mut t) = self.get(id) else { return false };
        t.title = title.trim().chars().take(120).collect();
        self.save(&t);
        true
    }

    /// Copy the first `keep` messages of a thread into a new one → its summary.
    pub fn fork(&self, id: &str, keep: Option<usize>) -> Option<ThreadSummary> {
        let src = self.get(id)?;
        let t = forked(&src, keep, ao_core::now_ms());
        self.save(&t);
        Some(summary(&t))
    }

    fn all(&self) -> Vec<Thread> {
        let _g = self.lock.lock();
        let mut out = Vec::new();
        if let Ok(rd) = std::fs::read_dir(&self.dir) {
            for e in rd.flatten() {
                let p = e.path();
                if p.extension().and_then(|x| x.to_str()) != Some("json") {
                    continue;
                }
                if let Some(t) = std::fs::read_to_string(&p).ok().and_then(|s| serde_json::from_str::<Thread>(&s).ok()) {
                    out.push(t);
                }
            }
        }
        out.sort_by_key(|t| std::cmp::Reverse(t.updated_ms));
        out
    }

    /// Every thread, most recently updated first.
    pub fn list(&self) -> Vec<ThreadSummary> {
        self.all().iter().map(summary).collect()
    }

    /// Full-text search over titles and messages, most recently updated first.
    pub fn search(&self, q: &str) -> Vec<SearchHit> {
        let terms = terms(q);
        self.all().iter().filter_map(|t| match_thread(t, &terms).map(|hit| SearchHit { summary: summary(t), hit })).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(role: &str, text: &str, ts: i64) -> Message {
        Message { ts, ..Message::new(role, text) }
    }

    fn thread(title: &str, msgs: Vec<Message>) -> Thread {
        Thread { id: "t1".into(), title: title.into(), created_ms: 1, updated_ms: 2, model: Some("m".into()), pinned: true, messages: msgs }
    }

    #[test]
    fn search_matches_messages_and_titles() {
        let t = thread("Fan noise", vec![msg("user", "Why are my **fans** loud?", 10), msg("assistant", "The GPU is hot; fans spin up.", 20)]);
        let hit = match_thread(&t, &terms("Fans")).unwrap().unwrap();
        assert_eq!(hit.ts, 20, "newest matching message wins");
        assert_eq!(hit.text, "The GPU is hot; fans spin up.");
        let hit = match_thread(&t, &terms("loud fans")).unwrap().unwrap();
        assert_eq!(hit, MatchSnippet { text: "Why are my fans loud?".into(), ts: 10 });
        assert_eq!(match_thread(&t, &terms("noise")), Some(None), "title-only match");
        assert_eq!(match_thread(&t, &terms("weather")), None);
        assert_eq!(match_thread(&t, &[]), None);
    }

    #[test]
    fn snippet_is_windowed() {
        let long = format!("{} needle {}", "a ".repeat(60), "b ".repeat(100));
        let t = thread("x", vec![msg("user", &long, 1)]);
        let hit = match_thread(&t, &terms("needle")).unwrap().unwrap();
        assert!(hit.text.starts_with('…'));
        assert!(hit.text.contains("needle"));
        assert_eq!(hit.text.chars().count(), 141);
    }

    #[test]
    fn fork_clamps_and_copies() {
        let t = thread("T", vec![msg("user", "a", 1), msg("assistant", "b", 2), msg("user", "c", 3)]);
        let f = forked(&t, Some(2), 99);
        assert_ne!(f.id, t.id);
        assert_eq!(f.messages.len(), 2);
        assert_eq!((f.title.as_str(), f.model.as_deref(), f.pinned, f.created_ms), ("T", Some("m"), false, 99));
        assert_eq!(forked(&t, Some(10), 0).messages.len(), 3);
        assert_eq!(forked(&t, None, 0).messages.len(), 3);
        assert_eq!(forked(&t, Some(0), 0).messages.len(), 0);
    }

    #[test]
    fn message_extra_roundtrips() {
        let mut m = msg("assistant", "hi", 1);
        m.extra.insert("followups".into(), serde_json::json!(["more?"]));
        let v = serde_json::to_value(&m).unwrap();
        assert_eq!(v["followups"][0], "more?");
        assert!(v.get("extra").is_none());
        let back: Message = serde_json::from_value(v).unwrap();
        assert_eq!(back.extra["followups"][0], "more?");
        let old: Message = serde_json::from_str(r#"{"role":"user","text":"x","ts":1}"#).unwrap();
        assert!(old.extra.is_empty());
    }

    #[test]
    fn summary_has_pinned_model_preview() {
        let t = thread("T", vec![msg("user", &"x".repeat(500), 1)]);
        let v = serde_json::to_value(summary(&t)).unwrap();
        assert_eq!(v["pinned"], true);
        assert_eq!(v["model"], "m");
        assert_eq!(v["preview"].as_str().unwrap().len(), 400);
    }
}
