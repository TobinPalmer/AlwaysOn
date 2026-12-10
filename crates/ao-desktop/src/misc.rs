//! Clipboard, desktop notifications, text-to-speech, open URL.

use crate::util::{blocking, ps_string};
use ao_core::actions::spec;
use ao_core::{cmd, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

// ---------------------------------------------------------------- clipboard

fn clipboard() -> ApiResult<arboard::Clipboard> {
    arboard::Clipboard::new().map_err(|e| ApiError::unsupported(format!("clipboard: {e}")))
}

fn clip_image_png() -> ApiResult<Option<(Vec<u8>, u32, u32)>> {
    let mut c = clipboard()?;
    match c.get_image() {
        Ok(img) => {
            let (w, h) = (img.width as u32, img.height as u32);
            let png = crate::util::encode_png_rgba(&img.bytes, w, h)?;
            Ok(Some((png, w, h)))
        }
        Err(_) => Ok(None),
    }
}

pub async fn clipboard_get() -> ApiResult<Value> {
    blocking(|| {
        let mut c = clipboard()?;
        if let Ok(t) = c.get_text() {
            if !t.is_empty() {
                let truncated = t.len() > 1_000_000;
                let text: String = if truncated { t.chars().take(1_000_000).collect() } else { t };
                return Ok(json!({ "kind": "text", "text": text, "truncated": truncated }));
            }
        }
        drop(c);
        if let Some((png, w, h)) = clip_image_png()? {
            let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
            return Ok(json!({ "kind": "image", "image": format!("data:image/png;base64,{b64}"), "width": w, "height": h }));
        }
        Ok(json!({ "kind": "empty" }))
    })
    .await
}

pub async fn clipboard_set_text(text: String) -> ApiResult<()> {
    blocking(move || clipboard()?.set_text(text).map_err(|e| ApiError::internal(format!("clipboard: {e}")))).await
}

async fn clipboard_set_image(data: String) -> ApiResult<()> {
    let b64 = data.split_once("base64,").map(|(_, b)| b).unwrap_or(&data);
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64.trim()).map_err(|e| ApiError::bad(format!("image: {e}")))?;
    blocking(move || {
        let img = image::load_from_memory(&bytes).map_err(|e| ApiError::bad(format!("image: {e}")))?.to_rgba8();
        let (w, h) = img.dimensions();
        let data = arboard::ImageData { width: w as usize, height: h as usize, bytes: img.into_raw().into() };
        clipboard()?.set_image(data).map_err(|e| ApiError::internal(format!("clipboard: {e}")))
    })
    .await
}

#[derive(Deserialize)]
struct ClipBody {
    text: Option<String>,
    /// PNG/JPEG as base64 or data URL.
    image: Option<String>,
}

async fn get_clipboard() -> ApiResult<Json<Value>> {
    Ok(Json(clipboard_get().await?))
}

async fn get_clipboard_image() -> ApiResult<Response> {
    let (png, _, _) = blocking(clip_image_png).await?.ok_or_else(|| ApiError::NotFound("no image on clipboard".into()))?;
    Ok(([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], png).into_response())
}

async fn post_clipboard(State(ctx): State<Ctx>, Json(b): Json<ClipBody>) -> ApiResult<Json<Value>> {
    if let Some(t) = b.text {
        clipboard_set_text(t).await?;
    } else if let Some(i) = b.image {
        clipboard_set_image(i).await?;
    } else {
        return Err(ApiError::bad("text or image required"));
    }
    ctx.timeline().info("clipboard", "Clipboard set from phone");
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- notify / speak / open

#[derive(Deserialize)]
struct NotifyBody {
    #[serde(default)]
    title: String,
    #[serde(default)]
    body: String,
}

async fn post_notify(State(ctx): State<Ctx>, Json(b): Json<NotifyBody>) -> ApiResult<Json<Value>> {
    if b.title.is_empty() && b.body.is_empty() {
        return Err(ApiError::bad("title or body required"));
    }
    let title = if b.title.is_empty() { "AlwaysOn".to_string() } else { b.title };
    ctx.notify_desktop(&title, &b.body);
    Ok(Json(json!({ "ok": true })))
}

pub async fn speak(text: &str, rate: Option<i32>, voice: Option<&str>) -> ApiResult<()> {
    let text: String = text.chars().take(5000).collect();
    if text.trim().is_empty() {
        return Err(ApiError::bad("text required"));
    }
    if cfg!(windows) {
        let rate = rate.unwrap_or(0).clamp(-10, 10);
        let voice = voice.map(|v| format!("try {{ $s.SelectVoice({}) }} catch {{}};", ps_string(v))).unwrap_or_default();
        let script = format!(
            "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; {voice} $s.Rate = {rate}; $s.Speak({});",
            ps_string(&text)
        );
        // Fire and forget: speaking can take a while.
        tokio::spawn(async move {
            let o = cmd::powershell(&script, Duration::from_secs(300)).await;
            if !o.ok() {
                tracing::warn!("speak failed: {}", o.stderr.trim());
            }
        });
        Ok(())
    } else if cfg!(target_os = "macos") {
        let mut c = cmd::command("say");
        c.arg(text);
        tokio::spawn(async move {
            let _ = cmd::run_cmd(c, Duration::from_secs(300)).await;
        });
        Ok(())
    } else {
        Err(ApiError::unsupported("tts"))
    }
}

#[derive(Deserialize)]
struct SpeakBody {
    text: String,
    rate: Option<i32>,
    voice: Option<String>,
}

async fn post_speak(Json(b): Json<SpeakBody>) -> ApiResult<Json<Value>> {
    speak(&b.text, b.rate, b.voice.as_deref()).await?;
    Ok(Json(json!({ "ok": true })))
}

const URL_SCHEMES: &[&str] = &[
    "http", "https", "mailto", "tel", "spotify", "steam", "discord", "ms-settings", "zoommtg", "msteams", "slack", "obsidian",
];

pub async fn open_url(url: &str) -> ApiResult<()> {
    let url = url.trim();
    let scheme = url.split_once(':').map(|(s, _)| s.to_ascii_lowercase()).unwrap_or_default();
    if !URL_SCHEMES.contains(&scheme.as_str()) {
        return Err(ApiError::bad(format!("only {} URLs can be opened", URL_SCHEMES.join(", "))));
    }
    if url.chars().any(|c| c.is_control() || c == '"') || url.len() > 4096 {
        return Err(ApiError::bad("invalid URL"));
    }
    if cfg!(windows) {
        // Via explorer.exe so the browser starts un-elevated even though the agent is elevated.
        // (explorer treats commas as switch separators; %2C is equivalent in URLs.)
        let u = url.replace(',', "%2C").replace(' ', "%20");
        let _ = cmd::run("explorer.exe", &[&u], Duration::from_secs(10)).await;
        Ok(())
    } else if cfg!(target_os = "macos") {
        let o = cmd::run("open", &[url], Duration::from_secs(10)).await;
        if o.ok() { Ok(()) } else { Err(ApiError::internal(o.stderr)) }
    } else {
        let o = cmd::run("xdg-open", &[url], Duration::from_secs(10)).await;
        if o.ok() { Ok(()) } else { Err(ApiError::unsupported(format!("xdg-open: {}", o.stderr.trim()))) }
    }
}

#[derive(Deserialize)]
struct UrlBody {
    url: String,
}

async fn post_open_url(State(ctx): State<Ctx>, Json(b): Json<UrlBody>) -> ApiResult<Json<Value>> {
    open_url(&b.url).await?;
    ctx.timeline().info("desktop", format!("Opened {}", b.url.chars().take(80).collect::<String>()));
    Ok(Json(json!({ "ok": true })))
}

pub fn start(ctx: &Ctx) {
    let has_display = cfg!(any(windows, target_os = "macos"))
        || std::env::var_os("DISPLAY").is_some()
        || std::env::var_os("WAYLAND_DISPLAY").is_some();
    ctx.set_cap("clipboard", has_display);
    ctx.set_cap("notify", true);
    ctx.set_cap("tts", cfg!(any(windows, target_os = "macos")));

    let a = ctx.actions();
    a.register(spec("clipboard.set", "Copy text to the computer's clipboard").args(json!({ "text": "string" })), |c, a: Value| async move {
        let t = a.get("text").and_then(|x| x.as_str()).ok_or_else(|| ApiError::bad("text required"))?.to_string();
        clipboard_set_text(t).await?;
        c.timeline().info("clipboard", "Clipboard set");
        Ok(json!({ "ok": true }))
    });
    a.register(spec("clipboard.get", "Read the computer's clipboard"), |_c, _a| async move { clipboard_get().await });
    a.register(spec("desktop.notify", "Show a notification on the computer").args(json!({ "title": "string", "body": "string" })), |c, a: Value| async move {
        let title = a.get("title").and_then(|x| x.as_str()).unwrap_or("AlwaysOn");
        let body = a.get("body").and_then(|x| x.as_str()).unwrap_or("");
        c.notify_desktop(title, body);
        Ok(json!({ "ok": true }))
    });
    a.register(spec("desktop.speak", "Say something out loud on the computer").args(json!({ "text": "string", "rate": "-10..10 (optional)" })), |_c, a: Value| async move {
        let t = a.get("text").and_then(|x| x.as_str()).ok_or_else(|| ApiError::bad("text required"))?;
        speak(t, a.get("rate").and_then(|x| x.as_i64()).map(|r| r as i32), a.get("voice").and_then(|x| x.as_str())).await?;
        Ok(json!({ "ok": true }))
    });
    a.register(spec("desktop.open_url", "Open a URL on the computer").args(json!({ "url": "http(s)://…" })), |c, a: Value| async move {
        let u = a.get("url").and_then(|x| x.as_str()).ok_or_else(|| ApiError::bad("url required"))?;
        open_url(u).await?;
        c.timeline().info("desktop", format!("Opened {}", u.chars().take(80).collect::<String>()));
        Ok(json!({ "ok": true }))
    });
}

pub fn routes() -> ModRouter {
    Router::new()
        .route("/clipboard", get(get_clipboard).post(post_clipboard))
        .route("/clipboard/image", get(get_clipboard_image))
        .route("/notify", post(post_notify))
        .route("/speak", post(post_speak))
        .route("/open-url", post(post_open_url))
}
