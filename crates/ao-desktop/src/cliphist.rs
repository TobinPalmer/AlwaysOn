//! Clipboard change watcher: publishes the `clipboard` topic on every change and keeps a short,
//! in-memory-only history of recent text clips (never written to disk). Content that password
//! managers mark as private (Windows `ExcludeClipboardContentFromMonitorProcessing` & co.) is
//! never recorded. Image clips keep a small JPEG thumbnail (≤512 px, in memory only) for
//! `GET /clipboard/history/{id}/thumb`; every clip records the app it came from (`source_app`).
use std::collections::hash_map::DefaultHasher;
use std::collections::VecDeque;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::platform;
use crate::util::blocking;

const MAX_ENTRIES: usize = 25;
/// Text kept per history entry (the live clipboard is still readable in full via GET /clipboard).
const MAX_TEXT: usize = 4000;
const PREVIEW: usize = 200;
/// Longest side of the thumbnail kept per image clip.
const THUMB_KEEP: u32 = 512;
/// `source_app` for clips the agent itself put on the clipboard (sent from the phone).
pub const SELF_APP: &str = "ao-agent.exe";
/// When the agent last wrote the clipboard (ms) — the next change within a few seconds is ours.
static SELF_SET_MS: AtomicI64 = AtomicI64::new(0);

/// Call right before the agent writes the clipboard so the clip is attributed to the phone.
pub fn note_self_set() {
    SELF_SET_MS.store(now_ms(), Ordering::Relaxed);
}

#[derive(Debug, PartialEq)]
struct Thumb {
    jpeg: Vec<u8>,
    w: u32,
    h: u32,
}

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
    /// Exe file name of the app that copied it (`ao-agent.exe` = sent from the phone); null if unknown.
    pub source_app: Option<String>,
    #[serde(skip)]
    hash: u64,
    #[serde(skip)]
    thumb: Option<Arc<Thumb>>,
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
    ClipEntry {
        id: 0,
        ts,
        kind: "text",
        text: Some(text),
        chars: Some(chars),
        width: None,
        height: None,
        source_app: None,
        hash: hash_of("text", t),
        thumb: None,
    }
}

fn preview(e: &ClipEntry) -> Value {
    json!({
        "id": e.id,
        "kind": e.kind,
        "preview": e.text.as_deref().map(|t| t.chars().take(PREVIEW).collect::<String>()),
        "chars": e.chars,
        "width": e.width,
        "height": e.height,
        "source_app": e.source_app,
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
    let thumb = make_thumb(&img.bytes, w, h).map(Arc::new);
    Some(ClipEntry { id: 0, ts, kind: "image", text: None, chars: None, width: Some(w), height: Some(h), source_app: None, hash, thumb })
}

/// Size that fits `w`×`h` inside a `max`×`max` box (never upscales, never 0).
fn fit(w: u32, h: u32, max: u32) -> (u32, u32) {
    let long = w.max(h).max(1);
    if long <= max {
        return (w.max(1), h.max(1));
    }
    let s = |v: u32| ((v as u64 * max as u64 + long as u64 / 2) / long as u64).max(1) as u32;
    (s(w), s(h))
}

/// RGBA → BGRA composited over white (JPEG has no alpha; transparent screenshots stay readable).
fn rgba_to_bgra_on_white(rgba: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(rgba.len());
    for p in rgba.as_chunks::<4>().0 {
        let a = p[3] as u32;
        let mix = |c: u8| ((c as u32 * a + 255 * (255 - a) + 127) / 255) as u8;
        out.extend_from_slice(&[mix(p[2]), mix(p[1]), mix(p[0]), 255]);
    }
    out
}

/// Downscale BGRA pixels to fit `max` and JPEG-encode them.
fn jpeg_fit(bgra: Vec<u8>, w: u32, h: u32, max: u32) -> Option<(Vec<u8>, u32, u32)> {
    let (tw, _) = fit(w, h, max);
    let f = crate::util::Frame { width: w, height: h, stride: w as usize * 4, bgra }.scaled(1.0, tw);
    let jpeg = f.jpeg(80).ok()?;
    Some((jpeg, f.width, f.height))
}

fn make_thumb(rgba: &[u8], w: u32, h: u32) -> Option<Thumb> {
    if w == 0 || h == 0 || rgba.len() < w as usize * h as usize * 4 {
        return None;
    }
    let bgra = rgba_to_bgra_on_white(&rgba[..w as usize * h as usize * 4]);
    let (jpeg, w, h) = jpeg_fit(bgra, w, h, THUMB_KEEP)?;
    Some(Thumb { jpeg, w, h })
}

/// The kept thumbnail, re-scaled down to `size` when smaller.
fn thumb_at(t: &Thumb, size: u32) -> Option<Vec<u8>> {
    if size >= t.w.max(t.h) {
        return Some(t.jpeg.clone());
    }
    let img = image::load_from_memory_with_format(&t.jpeg, image::ImageFormat::Jpeg).ok()?.to_rgba8();
    let (w, h) = img.dimensions();
    let (jpeg, _, _) = jpeg_fit(rgba_to_bgra_on_white(img.as_raw()), w, h, size)?;
    Some(jpeg)
}

/// Exe file name of the process that owns the clipboard right now (best effort).
fn source_app() -> Option<String> {
    if now_ms() - SELF_SET_MS.load(Ordering::Relaxed) < 4000 {
        return Some(SELF_APP.into());
    }
    let pid = platform::clipboard_owner_pid()?;
    if pid == std::process::id() {
        return Some(SELF_APP.into());
    }
    let exe = platform::exe_for_pid(pid)?;
    let name = exe.rsplit(['\\', '/']).next().unwrap_or(&exe).trim();
    (!name.is_empty()).then(|| name.to_string())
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
            Ok((false, snapshot().map(|mut e| {
                e.source_app = source_app();
                e
            })))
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

#[derive(Deserialize)]
struct ThumbQuery {
    size: Option<u32>,
}

async fn get_thumb(Path(id): Path<u64>, Query(q): Query<ThumbQuery>) -> Response {
    let size = q.size.unwrap_or(160).clamp(32, 1024);
    let t = HIST.lock().entries.iter().find(|e| e.id == id).and_then(|e| e.thumb.clone());
    let Some(t) = t else {
        return ApiError::NotFound("no such image".into()).into_response();
    };
    match blocking(move || thumb_at(&t, size).ok_or_else(|| ApiError::internal("thumbnail"))).await {
        Ok(jpeg) => ([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "private, max-age=3600")], jpeg).into_response(),
        Err(e) => e.into_response(),
    }
}

async fn delete_entry(State(ctx): State<Ctx>, Path(id): Path<u64>) -> ApiResult<Json<Value>> {
    {
        let mut h = HIST.lock();
        let before = h.entries.len();
        h.entries.retain(|e| e.id != id);
        if h.entries.len() == before {
            return Err(ApiError::NotFound(format!("clip {id}")));
        }
    }
    ctx.hub().publish("clipboard", topic_json());
    Ok(Json(json!({ "ok": true })))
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
        .route("/clipboard/history/{id}", axum::routing::delete(delete_entry))
        .route("/clipboard/history/{id}/copy", post(copy_entry))
        .route("/clipboard/history/{id}/thumb", get(get_thumb))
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

    #[test]
    fn fit_box() {
        assert_eq!(fit(100, 50, 512), (100, 50));
        assert_eq!(fit(3024, 4032, 512), (384, 512));
        assert_eq!(fit(4000, 10, 160), (160, 1));
        assert_eq!(fit(0, 0, 160), (1, 1));
    }

    #[test]
    fn alpha_on_white() {
        // opaque red, transparent black, half-transparent blue
        let px = rgba_to_bgra_on_white(&[255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 255, 128]);
        assert_eq!(&px[0..4], &[0, 0, 255, 255]);
        assert_eq!(&px[4..8], &[255, 255, 255, 255]);
        assert_eq!(&px[8..12], &[255, 127, 127, 255]);
    }

    #[test]
    fn thumbs_scale() {
        let (w, h) = (1200u32, 600u32);
        let rgba: Vec<u8> = (0..w * h).flat_map(|i| [(i % 251) as u8, 40, 200, 255]).collect();
        let t = make_thumb(&rgba, w, h).unwrap();
        assert_eq!((t.w, t.h), (512, 256));
        assert_eq!(&t.jpeg[..2], &[0xFF, 0xD8]);
        let small = thumb_at(&t, 160).unwrap();
        let img = image::load_from_memory(&small).unwrap();
        assert_eq!((img.width(), img.height()), (160, 80));
        assert_eq!(thumb_at(&t, 1024).unwrap(), t.jpeg);
        assert!(make_thumb(&rgba[..10], w, h).is_none());
    }
}
