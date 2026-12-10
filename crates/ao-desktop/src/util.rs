//! Shared helpers: viewer registry (camera/mic/screen privacy bookkeeping), caller identity,
//! streaming-WebSocket liveness, image encoding.

use ao_core::{ApiError, ApiResult, Ctx};
use axum::http::{header, HeaderMap};
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

// ---------------------------------------------------------------------------------------------
// Caller identity
// ---------------------------------------------------------------------------------------------

/// Name of the paired device making this request. The auth middleware (binary crate) already
/// validated the token; we re-resolve the name from `devices.json` so we don't depend on the
/// binary crate's extension type. Falls back to `?client=` and finally "a paired device".
pub fn caller_name(ctx: &Ctx, headers: &HeaderMap, query: Option<&str>, client: Option<&str>) -> String {
    if let Some(tok) = presented_token(headers, query) {
        let h = hex::encode(Sha256::digest(tok.as_bytes()));
        if let Ok(text) = std::fs::read_to_string(ctx.paths().devices_file()) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(list) = v.get("devices").and_then(|d| d.as_array()) {
                    for d in list {
                        if d.get("token_hash").and_then(|x| x.as_str()) == Some(h.as_str()) {
                            if let Some(n) = d.get("name").and_then(|x| x.as_str()) {
                                return n.to_string();
                            }
                        }
                    }
                }
            }
        }
    }
    client.map(|c| c.chars().take(48).collect()).filter(|c: &String| !c.is_empty()).unwrap_or_else(|| "a paired device".into())
}

fn presented_token(headers: &HeaderMap, query: Option<&str>) -> Option<String> {
    if let Some(v) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(t) = v.strip_prefix("Bearer ") {
            return Some(t.trim().to_string());
        }
    }
    if let Some(c) = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()) {
        for part in c.split(';') {
            if let Some(t) = part.trim().strip_prefix("ao_token=") {
                return Some(t.to_string());
            }
        }
    }
    query.and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("token=").map(|t| t.to_string())))
}

// ---------------------------------------------------------------------------------------------
// Viewer registry → topics `camera`, `mic`, `screen`
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Serialize)]
struct Viewer {
    id: u64,
    device: String,
    since_ms: i64,
    /// `view` (screen/camera/mic stream), `control` (remote input), `talk` (talkback).
    role: &'static str,
}

static VIEWERS: OnceLock<Mutex<HashMap<&'static str, Vec<Viewer>>>> = OnceLock::new();
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn viewers() -> parking_lot::MutexGuard<'static, HashMap<&'static str, Vec<Viewer>>> {
    VIEWERS.get_or_init(Default::default).lock()
}

/// RAII registration of a remote viewer. Publishes the topic on create and drop.
pub struct ViewerGuard {
    ctx: Ctx,
    topic: &'static str,
    id: u64,
}

pub fn publish_viewers(ctx: &Ctx, topic: &'static str) {
    let list = viewers().get(topic).cloned().unwrap_or_default();
    let watching: Vec<&Viewer> = list.iter().filter(|v| v.role == "view").collect();
    let since = watching.iter().map(|v| v.since_ms).min();
    let mut names: Vec<String> = watching.iter().map(|v| v.device.clone()).collect();
    names.dedup();
    let mut extra = serde_json::Map::new();
    for role in ["control", "talk"] {
        let r: Vec<String> = list.iter().filter(|v| v.role == role).map(|v| v.device.clone()).collect();
        if !r.is_empty() || (topic == "screen" && role == "control") || (topic == "mic" && role == "talk") {
            extra.insert(if role == "control" { "controllers".into() } else { "talkback".into() }, json!(r));
        }
    }
    let mut v = json!({ "active": !watching.is_empty(), "viewers": names, "since_ms": since });
    if let Some(o) = v.as_object_mut() {
        o.extend(extra);
    }
    ctx.hub().publish(topic, v);
}

impl ViewerGuard {
    pub fn new(ctx: &Ctx, topic: &'static str, role: &'static str, device: &str) -> Self {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        viewers().entry(topic).or_default().push(Viewer { id, device: device.to_string(), since_ms: ao_core::now_ms(), role });
        publish_viewers(ctx, topic);
        Self { ctx: ctx.clone(), topic, id }
    }
}

impl Drop for ViewerGuard {
    fn drop(&mut self) {
        if let Some(list) = viewers().get_mut(self.topic) {
            list.retain(|v| v.id != self.id);
        }
        publish_viewers(&self.ctx, self.topic);
    }
}

/// Is anyone currently registered on `topic` with `role`?
pub fn has_viewers(topic: &str, role: &str) -> bool {
    viewers().get(topic).map(|l| l.iter().any(|v| v.role == role)).unwrap_or(false)
}

/// "45s", "3m 12s", "1h 05m".
pub fn fmt_duration(d: std::time::Duration) -> String {
    let s = d.as_secs();
    if s < 60 {
        format!("{s}s")
    } else if s < 3600 {
        format!("{}m {:02}s", s / 60, s % 60)
    } else {
        format!("{}h {:02}m", s / 3600, (s % 3600) / 60)
    }
}

pub fn publish_idle_topics(ctx: &Ctx) {
    for t in ["camera", "mic", "screen"] {
        publish_viewers(ctx, t);
    }
}

// ---------------------------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------------------------

/// Run blocking platform code off the runtime.
pub async fn blocking<T: Send + 'static>(f: impl FnOnce() -> ApiResult<T> + Send + 'static) -> ApiResult<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| ApiError::internal(format!("task failed: {e}")))?
}

/// Percent-encode a query value.
pub fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Base64 for safely embedding arbitrary user text in a PowerShell script.
pub fn ps_string(s: &str) -> String {
    use base64::Engine;
    let b = base64::engine::general_purpose::STANDARD.encode(s.as_bytes());
    format!("([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{b}')))")
}

/// Small FNV-1a over u64 words – cheap change detection for screen frames.
pub fn quick_hash(data: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    let chunks = data.chunks_exact(8);
    let rem = chunks.remainder();
    for c in chunks {
        h ^= u64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]);
        h = h.wrapping_mul(0x100000001b3);
    }
    for b in rem {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// A BGRA frame (top-down, tightly packed unless `stride` says otherwise).
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub stride: usize,
    pub bgra: Vec<u8>,
}

impl Frame {
    fn packed(self) -> Frame {
        let row = self.width as usize * 4;
        if self.stride == row {
            return self;
        }
        let mut out = Vec::with_capacity(row * self.height as usize);
        for y in 0..self.height as usize {
            out.extend_from_slice(&self.bgra[y * self.stride..y * self.stride + row]);
        }
        Frame { width: self.width, height: self.height, stride: row, bgra: out }
    }

    /// Downscale so the output fits `max_w` (keeps aspect). `scale` in (0,1] multiplies first.
    pub fn scaled(self, scale: f32, max_w: u32) -> Frame {
        let f = self.packed();
        let mut tw = ((f.width as f32) * scale.clamp(0.05, 1.0)).round() as u32;
        if max_w > 0 {
            tw = tw.min(max_w);
        }
        tw = tw.max(16);
        if tw >= f.width {
            return f;
        }
        let th = ((f.height as u64 * tw as u64) / f.width as u64).max(16) as u32;
        use fast_image_resize as fr;
        let (w, h) = (f.width, f.height);
        let src = match fr::images::Image::from_vec_u8(w, h, f.bgra, fr::PixelType::U8x4) {
            Ok(s) => s,
            Err(_) => return Frame { width: 0, height: 0, stride: 0, bgra: vec![] },
        };
        let mut dst = fr::images::Image::new(tw, th, fr::PixelType::U8x4);
        let opts = fr::ResizeOptions::new().resize_alg(fr::ResizeAlg::Convolution(fr::FilterType::Bilinear)).use_alpha(false);
        let mut r = fr::Resizer::new();
        if r.resize(&src, &mut dst, &opts).is_err() {
            return Frame { width: 0, height: 0, stride: 0, bgra: vec![] };
        }
        Frame { width: tw, height: th, stride: tw as usize * 4, bgra: dst.into_vec() }
    }

    pub fn jpeg(&self, quality: u8) -> ApiResult<Vec<u8>> {
        if self.width == 0 || self.height == 0 {
            return Err(ApiError::internal("empty frame"));
        }
        let packed;
        let data = if self.stride == self.width as usize * 4 {
            &self.bgra
        } else {
            packed = Frame { width: self.width, height: self.height, stride: self.stride, bgra: self.bgra.clone() }.packed();
            &packed.bgra
        };
        encode_jpeg(data, self.width, self.height, quality)
    }
}

pub fn encode_jpeg(bgra: &[u8], w: u32, h: u32, quality: u8) -> ApiResult<Vec<u8>> {
    if w > u16::MAX as u32 || h > u16::MAX as u32 {
        return Err(ApiError::internal("frame too large"));
    }
    let mut out = Vec::with_capacity((w * h / 8) as usize);
    let enc = jpeg_encoder::Encoder::new(&mut out, quality.clamp(10, 95));
    enc.encode(bgra, w as u16, h as u16, jpeg_encoder::ColorType::Bgra).map_err(|e| ApiError::internal(format!("jpeg: {e}")))?;
    Ok(out)
}

/// PNG-encode RGBA pixels.
pub fn encode_png_rgba(rgba: &[u8], w: u32, h: u32) -> ApiResult<Vec<u8>> {
    use image::ImageEncoder;
    let mut out = Vec::new();
    image::codecs::png::PngEncoder::new(&mut out)
        .write_image(rgba, w, h, image::ExtendedColorType::Rgba8)
        .map_err(|e| ApiError::internal(format!("png: {e}")))?;
    Ok(out)
}
