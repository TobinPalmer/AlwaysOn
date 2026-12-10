//! Clipboard change watcher: publishes the `clipboard` topic on every change and keeps a short,
//! in-memory-only history of recent text clips (never written to disk). Content that password
//! managers mark as private (Windows `ExcludeClipboardContentFromMonitorProcessing` & co.) is
//! never recorded.
use std::collections::hash_map::DefaultHasher;
use std::collections::VecDeque;
use std::hash::{Hash, Hasher};
use std::time::Duration;

use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{json, Value};

use crate::platform;
use crate::util::blocking;

const MAX_ENTRIES: usize = 25;
/// Text kept per history entry (the live clipboard is still readable in full via GET /clipboard).
const MAX_TEXT: usize = 4000;
const PREVIEW: usize = 200;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ClipEntry {
    pub id: u64,
    pub ts: i64,
    /// `text` | `image`
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Full length in characters (text may be cut to 4000).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chars: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip)]
    hash: u64,
}

#[derive(Default)]
struct History {
    entries: VecDeque<ClipEntry>,
    next_id: u64,
    changed_ms: Option<i64>,
    /// Last change was skipped because the source marked it private.
    private: bool,
}

static HIST: Lazy<Mutex<History>> = Lazy::new(Default::default);

fn hash_of(kind: &str, s: &str) -> u64 {
    let mut h = DefaultHasher::new();
    kind.hash(&mut h);
    s.hash(&mut h);
    h.finish()
}

/// Push a clip, moving an identical earlier clip to the top instead of duplicating it.
fn push(h: &mut History, mut e: ClipEntry) {
    h.entries.retain(|x| x.hash != e.hash);
    h.next_id += 1;
    e.id = h.next_id;
    h.entries.push_front(e);
    h.entries.truncate(MAX_ENTRIES);
}

fn text_entry(t: &str, ts: i64) -> ClipEntry {
    let chars = t.chars().count();
    let text: String = t.chars().take(MAX_TEXT).collect();
    ClipEntry { id: 0, ts, kind: "text", text: Some(text), chars: Some(chars), width: None, height: None, hash: hash_of("text", t) }
}

fn preview(e: &ClipEntry) -> Value {
    json!({
        "id": e.id,
        "kind": e.kind,
        "preview": e.text.as_deref().map(|t| t.chars().take(PREVIEW).collect::<String>()),
        "chars": e.chars,
        "width": e.width,
        "height": e.height,
    })
}

fn topic_json() -> Value {
    let h = HIST.lock();
    json!({
        "changed_ms": h.changed_ms,
        "private": h.private,
        "latest": h.entries.front().map(preview),
        "count": h.entries.len(),
    })
}

/// Read the clipboard (blocking): text, else image size, else nothing.
fn snapshot() -> Option<ClipEntry> {
    let mut c = arboard::Clipboard::new().ok()?;
    let ts = now_ms();
    if let Ok(t) = c.get_text() {
        if !t.trim().is_empty() {
            return Some(text_entry(&t, ts));
        }
    }
    let img = c.get_image().ok()?;
    let (w, h) = (img.width as u32, img.height as u32);
    let mut hs = DefaultHasher::new();
    img.bytes.len().hash(&mut hs);
    img.bytes.iter().step_by(4099).for_each(|b| b.hash(&mut hs));
    let hash = hash_of("image", &format!("{w}x{h}:{}", hs.finish()));
    Some(ClipEntry { id: 0, ts, kind: "image", text: None, chars: None, width: Some(w), height: Some(h), hash })
}

async fn watch(ctx: Ctx) {
    let mut last_seq: Option<u32> = None;
    let mut last_hash: Option<u64> = None;
    let mut first = true;
    loop {
        if !first {
            tokio::time::sleep(Duration::from_millis(1500)).await;
        }
        let seq = platform::clipboard_seq();
        if seq.is_some() && seq == last_seq {
            continue; // Windows: nothing changed, don't touch the clipboard at all
        }
        last_seq = seq;
        let (private, snap) = blocking(|| {
            if platform::clipboard_private() {
                return Ok((true, None));
            }
            Ok((false, snapshot()))
        })
        .await
        .unwrap_or((false, None));
        let hash = snap.as_ref().map(|e| e.hash);
        if !private && hash == last_hash {
            first = false;
            continue; // polled platforms: same content
        }
        last_hash = hash;
        {
            let mut h = HIST.lock();
            h.private = private;
            if !first {
                h.changed_ms = Some(now_ms());
            }
            if let Some(e) = snap {
                push(&mut h, e);
            }
        }
        if !first {
            ctx.hub().publish("clipboard", topic_json());
        }
        first = false;
    }
}

async fn get_history() -> Json<Value> {
    let h = HIST.lock();
    Json(json!({ "entries": h.entries.iter().collect::<Vec<_>>(), "max": MAX_ENTRIES }))
}

async fn clear_history(State(ctx): State<Ctx>) -> Json<Value> {
    HIST.lock().entries.clear();
    ctx.hub().publish("clipboard", topic_json());
    Json(json!({ "ok": true }))
}

async fn copy_entry(State(ctx): State<Ctx>, Path(id): Path<u64>) -> ApiResult<Json<Value>> {
    let text = {
        let h = HIST.lock();
        let e = h.entries.iter().find(|e| e.id == id).ok_or_else(|| ApiError::NotFound(format!("clip {id}")))?;
        e.text.clone().ok_or_else(|| ApiError::bad("only text clips can be copied back"))?
    };
    crate::misc::clipboard_set_text(text).await?;
    ctx.timeline().info("clipboard", "Clipboard restored from history");
    Ok(Json(json!({ "ok": true })))
}

pub fn start(ctx: &Ctx, has_display: bool) {
    ctx.set_cap("clipboard_history", has_display);
    if has_display {
        ctx.hub().publish("clipboard", topic_json());
        tokio::spawn(watch(ctx.clone()));
    }
}

pub fn routes() -> ModRouter {
    Router::new()
        .route("/clipboard/history", get(get_history).delete(clear_history))
        .route("/clipboard/history/{id}/copy", post(copy_entry))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedupe_and_cap() {
        let mut h = History::default();
        push(&mut h, text_entry("a", 1));
        push(&mut h, text_entry("b", 2));
        push(&mut h, text_entry("a", 3));
        assert_eq!(h.entries.iter().map(|e| e.text.as_deref().unwrap()).collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!(h.entries[0].id, 3);
        for i in 0..40 {
            push(&mut h, text_entry(&i.to_string(), i));
        }
        assert_eq!(h.entries.len(), MAX_ENTRIES);
        let long = "x".repeat(MAX_TEXT + 10);
        let e = text_entry(&long, 0);
        assert_eq!(e.chars, Some(MAX_TEXT + 10));
        assert_eq!(e.text.unwrap().len(), MAX_TEXT);
    }
}
