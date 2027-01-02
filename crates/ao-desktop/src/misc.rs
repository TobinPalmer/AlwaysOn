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
    crate::cliphist::note_self_set();
    blocking(move || clipboard()?.set_text(text).map_err(|e| ApiError::internal(format!("clipboard: {e}")))).await
}

async fn clipboard_set_image(data: String) -> ApiResult<()> {
    let b64 = data.split_once("base64,").map(|(_, b)| b).unwrap_or(&data);
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64.trim()).map_err(|e| ApiError::bad(format!("image: {e}")))?;
    crate::cliphist::note_self_set();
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

// POST /notify lives in notify_store (interactive toasts, receipts, replies).

/// Speech in progress (aborting the task drops the child, which `kill_on_drop` ends).
static SPEAKING: parking_lot::Mutex<Vec<tokio::task::AbortHandle>> = parking_lot::Mutex::new(Vec::new());

fn track_speech(h: tokio::task::JoinHandle<()>) {
    let mut v = SPEAKING.lock();
    v.retain(|a| !a.is_finished());
    v.push(h.abort_handle());
}

/// Stop anything being spoken right now. Returns how many utterances were cut off.
pub fn stop_speaking() -> usize {
    let mut v = SPEAKING.lock();
    let n = v.iter().filter(|a| !a.is_finished()).count();
    for a in v.drain(..) {
        a.abort();
    }
    n
}

async fn post_speak_stop() -> Json<Value> {
    let n = stop_speaking();
    Json(json!({ "ok": true, "stopped": n }))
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
        track_speech(tokio::spawn(async move {
            let o = cmd::powershell(&script, Duration::from_secs(300)).await;
            if !o.ok() {
                tracing::warn!("speak failed: {}", o.stderr.trim());
            }
        }));
        Ok(())
    } else if cfg!(target_os = "macos") {
        let mut c = cmd::command("say");
        if let Some(v) = voice.filter(|v| !v.trim().is_empty()) {
            c.arg("-v").arg(v);
        }
        if let Some(r) = rate {
            // SAPI-style -10..10 → words per minute around the default 175.
            c.arg("-r").arg((175 + r.clamp(-10, 10) * 12).to_string());
        }
        c.arg(text);
        track_speech(tokio::spawn(async move {
            let _ = cmd::run_cmd(c, Duration::from_secs(300)).await;
        }));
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

// ---------------------------------------------------------------- voices

/// Parse `say -v '?'` lines: `Name With Spaces   en_US    # sample sentence`.
pub fn parse_say_voices(out: &str) -> Vec<Value> {
    out.lines()
        .filter_map(|l| {
            let left = l.split('#').next()?.trim_end();
            let (name, lang) = left.rsplit_once(char::is_whitespace)?;
            let name = name.trim();
            (!name.is_empty() && lang.contains(['_', '-'])).then(|| json!({ "name": name, "lang": lang.replace('_', "-"), "gender": null }))
        })
        .collect()
}

/// Parse the PowerShell voice dump (one object or an array of `{name, culture, gender}`).
pub fn parse_sapi_voices(out: &str) -> Vec<Value> {
    let v: Value = serde_json::from_str(out.trim()).unwrap_or(Value::Null);
    let items = match v {
        Value::Array(a) => a,
        Value::Object(_) => vec![v],
        _ => Vec::new(),
    };
    items
        .iter()
        .filter_map(|x| {
            let name = x.get("name").and_then(Value::as_str)?.to_string();
            let gender = x.get("gender").and_then(Value::as_str).filter(|g| !g.is_empty() && *g != "NotSet").map(str::to_ascii_lowercase);
            Some(json!({ "name": name, "lang": x.get("culture").and_then(Value::as_str).unwrap_or(""), "gender": gender }))
        })
        .collect()
}

pub async fn voices() -> ApiResult<Value> {
    if cfg!(windows) {
        let script = "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; \
            Write-Output $s.Voice.Name; \
            @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $v = $_.VoiceInfo; \
            [pscustomobject]@{ name = $v.Name; culture = $v.Culture.Name; gender = \"$($v.Gender)\" } }) | ConvertTo-Json -Compress";
        let o = cmd::powershell(script, Duration::from_secs(20)).await;
        if !o.ok() {
            return Err(ApiError::Internal(anyhow::anyhow!("listing voices failed: {}", o.stderr.trim())));
        }
        let (default, rest) = o.stdout.trim().split_once('\n').unwrap_or(("", o.stdout.trim()));
        Ok(json!({ "voices": parse_sapi_voices(rest), "default": Some(default.trim()).filter(|d| !d.is_empty()) }))
    } else if cfg!(target_os = "macos") {
        let o = cmd::run("say", &["-v", "?"], Duration::from_secs(10)).await;
        Ok(json!({ "voices": parse_say_voices(&o.stdout), "default": null }))
    } else {
        Err(ApiError::unsupported("tts"))
    }
}

async fn get_voices() -> ApiResult<Json<Value>> {
    Ok(Json(voices().await?))
}

// ---------------------------------------------------------------- find my PC

#[derive(Deserialize, Default)]
struct FindBody {
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    volume: Option<f64>,
    /// Flash every window's caption/taskbar button too (default true).
    #[serde(default)]
    flash: Option<bool>,
}

const FIND_TEXT: &str = "Over here! I'm over here! Over here!";

/// Unmute, turn the volume up, say something and pop a notification. Returns the previous
/// volume so the phone can restore it.
pub async fn find_pc(ctx: &Ctx, message: Option<String>, volume: Option<f64>, flash: bool) -> ApiResult<Value> {
    let prev = crate::audio::current(ctx).await.ok();
    let mut audio_ok = true;
    if crate::audio::set_mute(ctx, Some(false)).await.is_err() {
        audio_ok = false;
    }
    if crate::audio::set_volume(ctx, Some(volume.unwrap_or(1.0).clamp(0.1, 1.0)), None).await.is_err() {
        audio_ok = false;
    }
    let text = message.filter(|m| !m.trim().is_empty()).unwrap_or_else(|| FIND_TEXT.into());
    let flashed = flash && blocking(crate::platform::flash_windows).await.is_ok_and(|n| n > 0);
    let spoke = speak(&text, Some(0), None).await.is_ok();
    ctx.notify_desktop("Find My PC", "Someone is looking for this PC from their phone.");
    ctx.timeline().info("desktop", "Find My PC triggered");
    if !spoke && !audio_ok {
        return Err(ApiError::unsupported("find my PC (no audio or text-to-speech on this computer)"));
    }
    Ok(json!({
        "ok": true,
        "spoke": spoke,
        "notified": true,
        "flashed": flashed,
        "restore": prev.map(|p| json!({ "volume": p.volume, "muted": p.muted })),
    }))
}

async fn post_find_pc(State(ctx): State<Ctx>, body: Option<Json<FindBody>>) -> ApiResult<Json<Value>> {
    let b = body.map(|b| b.0).unwrap_or_default();
    Ok(Json(find_pc(&ctx, b.message, b.volume, b.flash.unwrap_or(true)).await?))
}

const URL_SCHEMES: &[&str] = &[
    "http", "https", "mailto", "tel", "spotify", "steam", "discord", "ms-settings", "zoommtg", "msteams", "slack", "obsidian",
];

fn url_scheme_ok(url: &str) -> bool {
    let scheme = url.split_once(':').map(|(s, _)| s.to_ascii_lowercase()).unwrap_or_default();
    URL_SCHEMES.contains(&scheme.as_str())
}

/// Would `open_url` accept this (scheme allow-list, no control chars / quotes, ≤ 4 KB)?
pub fn url_allowed(url: &str) -> bool {
    let url = url.trim();
    url_scheme_ok(url) && !(url.chars().any(|c| c.is_control() || c == '"') || url.len() > 4096)
}

pub async fn open_url(url: &str) -> ApiResult<()> {
    let url = url.trim();
    if !url_scheme_ok(url) {
        return Err(ApiError::bad(format!("only {} URLs can be opened", URL_SCHEMES.join(", "))));
    }
    if !url_allowed(url) {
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
    crate::cliphist::start(ctx, has_display);
    ctx.set_cap("notify", true);
    ctx.set_cap("tts", cfg!(any(windows, target_os = "macos")));
    ctx.set_cap("tts_stop", cfg!(any(windows, target_os = "macos")));
    crate::notify_store::start(ctx);

    let a = ctx.actions();
    a.register(spec("clipboard.set", "Copy text to the computer's clipboard").args(json!({ "text": "string" })), |c, a: Value| async move {
        let t = a.get("text").and_then(|x| x.as_str()).ok_or_else(|| ApiError::bad("text required"))?.to_string();
        clipboard_set_text(t).await?;
        c.timeline().info("clipboard", "Clipboard set");
        Ok(json!({ "ok": true }))
    });
    a.register(spec("clipboard.get", "Read the computer's clipboard"), |_c, _a| async move { clipboard_get().await });
    a.register(
        spec("desktop.find_pc", "Make the computer speak out loud at full volume so you can find it").args(json!({ "message": "optional text to say" })),
        |c, a: Value| async move { find_pc(&c, a.get("message").and_then(|x| x.as_str()).map(String::from), None, true).await },
    );
    a.register(spec("desktop.notify", "Show a notification on the computer").args(json!({ "title": "string", "body": "string" })), |c, a: Value| async move {
        let title = a.get("title").and_then(|x| x.as_str()).unwrap_or("AlwaysOn");
        let body = a.get("body").and_then(|x| x.as_str()).unwrap_or("");
        let id = crate::notify_store::new_id();
        crate::notify_store::show(&c, &id, title, body, &[], false).await?;
        Ok(json!({ "ok": true, "id": id }))
    });
    a.register(spec("desktop.stop_speaking", "Stop anything the computer is saying out loud"), |_c, _a: Value| async move {
        Ok(json!({ "ok": true, "stopped": stop_speaking() }))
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
        .route("/notify", post(crate::notify_store::post_notify))
        .route("/speak", post(post_speak))
        .route("/speak/stop", post(post_speak_stop))
        .route("/tts/voices", get(get_voices))
        .route("/find-pc", post(post_find_pc))
        .route("/open-url", post(post_open_url))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_say_voices() {
        let out = "Alex                en_US    # Most people recognize me by my voice.\nGood News           en_US    # Hello!\nAmélie              fr_CA    # Bonjour\n";
        let v = parse_say_voices(out);
        assert_eq!(v.len(), 3);
        assert_eq!(v[1]["name"], "Good News");
        assert_eq!(v[2]["lang"], "fr-CA");
    }

    #[test]
    fn parses_sapi_voices() {
        let one = r#"{"name":"Microsoft Zira Desktop","culture":"en-US","gender":"Female"}"#;
        assert_eq!(parse_sapi_voices(one)[0]["gender"], "female");
        let many = r#"[{"name":"A","culture":"en-US","gender":"Male"},{"name":"B","culture":"en-GB","gender":"NotSet"}]"#;
        let v = parse_sapi_voices(many);
        assert_eq!(v.len(), 2);
        assert_eq!(v[1]["gender"], Value::Null);
        assert!(parse_sapi_voices("").is_empty());
    }
}
