//! Assistant memory: short facts the user (or the assistant, when the user states a durable
//! preference) wants remembered across chats. Persisted at `<data>/ai/memory.json`, injected into
//! chat prompts. The model saves new facts / cites used ones through the ```meta block
//! (see `hints::split_meta`).
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;

pub const MAX_ITEMS: usize = 50;
pub const MAX_TEXT: usize = 240;
/// Budget for the prompt section.
const PROMPT_CHARS: usize = 3000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MemoryItem {
    pub id: String,
    pub text: String,
    pub created_ms: i64,
    /// `user` | `ai`
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
}

fn new_id() -> String {
    format!("m-{}", &uuid::Uuid::new_v4().simple().to_string()[..10])
}

fn clip(s: &str, n: usize) -> String {
    s.trim().chars().take(n).collect::<String>().trim().to_string()
}

/// Validate a `PUT /ai/memory` body's `items` (order kept): must be an array of ≤ 50; text is
/// trimmed/clipped to 240 chars (empty items dropped), `source` normalized to `user|ai`, missing
/// ids/timestamps filled in, duplicate ids re-issued.
pub fn normalize(items: &Value, now: i64) -> Result<Vec<MemoryItem>, String> {
    let arr = items.as_array().ok_or("items must be an array")?;
    if arr.len() > MAX_ITEMS {
        return Err(format!("Memory holds up to {MAX_ITEMS} items"));
    }
    let mut out: Vec<MemoryItem> = Vec::new();
    for it in arr {
        let text = match it.get("text") {
            Some(Value::String(s)) => clip(s, MAX_TEXT),
            Some(v) if !v.is_null() => clip(&v.to_string(), MAX_TEXT),
            _ => String::new(),
        };
        if text.is_empty() {
            continue;
        }
        let mut id = match it.get("id") {
            Some(Value::String(s)) => clip(s, 64),
            Some(Value::Number(n)) => n.to_string(),
            _ => String::new(),
        };
        if id.is_empty() || out.iter().any(|m| m.id == id) {
            id = new_id();
        }
        let created_ms = it.get("created_ms").and_then(Value::as_f64).filter(|v| *v > 0.0).map(|v| v as i64).unwrap_or(now);
        let source = if it.get("source").and_then(Value::as_str) == Some("ai") { "ai" } else { "user" }.to_string();
        let thread_id = it.get("thread_id").and_then(Value::as_str).map(|s| clip(s, 64)).filter(|s| !s.is_empty());
        out.push(MemoryItem { id, text, created_ms, source, thread_id });
    }
    Ok(out)
}

/// Add an AI-saved fact (newest first). Skips empty and case-insensitive duplicates; when full,
/// drops the oldest AI-saved item (user items are never evicted — then nothing is saved).
pub fn add_to(items: &mut Vec<MemoryItem>, text: &str, thread_id: Option<&str>, now: i64) -> Option<MemoryItem> {
    let text = clip(text, MAX_TEXT);
    if text.is_empty() {
        return None;
    }
    let lc = text.to_lowercase();
    if items.iter().any(|m| m.text.to_lowercase() == lc) {
        return None;
    }
    if items.len() >= MAX_ITEMS {
        let oldest_ai = items.iter().enumerate().filter(|(_, m)| m.source == "ai").min_by_key(|(_, m)| m.created_ms).map(|(i, _)| i)?;
        items.remove(oldest_ai);
    }
    let item = MemoryItem { id: new_id(), text, created_ms: now, source: "ai".into(), thread_id: thread_id.map(str::to_string) };
    items.insert(0, item.clone());
    Some(item)
}

/// Prompt section listing the facts as `- id: text` (newest first, within a char budget).
pub fn prompt_section(items: &[MemoryItem]) -> Option<String> {
    if items.is_empty() {
        return None;
    }
    let mut s = String::from("Things to remember about the user (id: fact):\n");
    for m in items {
        let line = format!("- {}: {}\n", m.id, m.text);
        if s.len() + line.len() > PROMPT_CHARS {
            break;
        }
        s.push_str(&line);
    }
    Some(s)
}

pub struct Memory {
    file: PathBuf,
    items: Mutex<Vec<MemoryItem>>,
}

impl Memory {
    pub fn load(file: PathBuf) -> Self {
        let items = std::fs::read_to_string(&file).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()).map(|v| v.get("items").cloned().unwrap_or(v)).and_then(|v| normalize(&v, ao_core::now_ms()).ok()).unwrap_or_default();
        Self { file, items: Mutex::new(items) }
    }

    fn persist(&self, items: &[MemoryItem]) {
        if let Some(dir) = self.file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(s) = serde_json::to_string_pretty(&serde_json::json!({ "items": items })) {
            let tmp = self.file.with_extension("json.tmp");
            if std::fs::write(&tmp, s).is_ok() {
                let _ = std::fs::rename(tmp, &self.file);
            }
        }
    }

    pub fn list(&self) -> Vec<MemoryItem> {
        self.items.lock().clone()
    }

    /// Replace everything (`PUT /ai/memory`).
    pub fn replace(&self, items: &Value) -> Result<Vec<MemoryItem>, String> {
        let next = normalize(items, ao_core::now_ms())?;
        let mut g = self.items.lock();
        *g = next.clone();
        self.persist(&g);
        Ok(next)
    }

    /// Save a fact the model chose to remember.
    pub fn add_ai(&self, text: &str, thread_id: Option<&str>) -> Option<MemoryItem> {
        let mut g = self.items.lock();
        let item = add_to(&mut g, text, thread_id, ao_core::now_ms())?;
        self.persist(&g);
        Some(item)
    }

    /// `{id, text}` of the given ids that exist (in the given order, deduped).
    pub fn lookup(&self, ids: &[String]) -> Vec<(String, String)> {
        let g = self.items.lock();
        let mut out: Vec<(String, String)> = Vec::new();
        for id in ids {
            if out.iter().any(|(i, _)| i == id) {
                continue;
            }
            if let Some(m) = g.iter().find(|m| &m.id == id) {
                out.push((m.id.clone(), m.text.clone()));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalize_validates() {
        assert_eq!(normalize(&json!({}), 1).unwrap_err(), "items must be an array");
        let many: Vec<Value> = (0..51).map(|i| json!({"id": i.to_string(), "text": "x"})).collect();
        assert_eq!(normalize(&json!(many), 1).unwrap_err(), "Memory holds up to 50 items");
        let v = normalize(
            &json!([
                {"id": "a", "text": "  likes silent mode ", "source": "ai", "created_ms": 5},
                {"id": "a", "text": "x".repeat(300), "source": "bogus"},
                {"text": ""},
                {"text": "no id", "thread_id": "t1"}
            ]),
            99,
        )
        .unwrap();
        assert_eq!(v.len(), 3);
        assert_eq!((v[0].id.as_str(), v[0].text.as_str(), v[0].source.as_str(), v[0].created_ms), ("a", "likes silent mode", "ai", 5));
        assert_ne!(v[1].id, "a", "duplicate id re-issued");
        assert_eq!((v[1].text.chars().count(), v[1].source.as_str(), v[1].created_ms), (240, "user", 99));
        assert!(v[2].id.starts_with("m-"));
        assert_eq!(v[2].thread_id.as_deref(), Some("t1"));
    }

    #[test]
    fn add_dedupes_and_evicts_oldest_ai() {
        let mut items = vec![];
        let a = add_to(&mut items, "Mines overnight", Some("t"), 1).unwrap();
        assert_eq!((a.source.as_str(), a.thread_id.as_deref()), ("ai", Some("t")));
        assert!(add_to(&mut items, "mines OVERNIGHT", None, 2).is_none());
        assert!(add_to(&mut items, "   ", None, 2).is_none());
        // fill with user items + one more ai
        for i in 0..48 {
            items.push(MemoryItem { id: format!("u{i}"), text: format!("u{i}"), created_ms: 0, source: "user".into(), thread_id: None });
        }
        add_to(&mut items, "second", None, 3).unwrap();
        assert_eq!(items.len(), 50);
        let n = add_to(&mut items, "third", None, 4).unwrap();
        assert_eq!(items[0].id, n.id);
        assert_eq!(items.len(), 50);
        assert!(!items.iter().any(|m| m.text == "Mines overnight"), "oldest ai item evicted");
        // only user items left → nothing saved
        items.retain(|m| m.source == "user");
        while items.len() < 50 {
            items.push(MemoryItem { id: format!("x{}", items.len()), text: format!("x{}", items.len()), created_ms: 0, source: "user".into(), thread_id: None });
        }
        assert!(add_to(&mut items, "fourth", None, 5).is_none());
    }

    #[test]
    fn prompt_lists_ids() {
        assert!(prompt_section(&[]).is_none());
        let items = normalize(&json!([{"id": "m-1", "text": "Has an RTX 5080"}]), 1).unwrap();
        assert!(prompt_section(&items).unwrap().contains("- m-1: Has an RTX 5080"));
    }
}
