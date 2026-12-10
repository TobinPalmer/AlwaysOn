//! `audio` topic: master volume / mute, mic mute, output device list + switching.

use crate::audio_route;
use crate::platform::{self, AudioState};
use crate::util::blocking;
use ao_core::actions::spec;
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

static POKE: Mutex<Option<mpsc::Sender<()>>> = Mutex::new(None);
/// Set when the default output is changed by hand (cancels an auto-switch "return").
static MANUAL: AtomicBool = AtomicBool::new(false);

pub(crate) fn poke() {
    if let Some(tx) = POKE.lock().as_ref() {
        let _ = tx.send(());
    }
}

fn poll_loop(ctx: Ctx, rx: mpsc::Receiver<()>) {
    let mut last: Option<AudioState> = None;
    let mut errors = 0u32;
    let mut switcher = audio_route::Switcher::default();
    let mut triggers = audio_route::TriggerSwitcher::default();
    loop {
        if MANUAL.swap(false, Ordering::Relaxed) {
            switcher.manual();
            triggers.manual();
        }
        match platform::audio_state() {
            Err(ApiError::Unsupported(_)) => {
                ctx.set_cap("audio", false);
                return;
            }
            Err(e) => {
                errors += 1;
                if errors == 1 || errors.is_multiple_of(60) {
                    tracing::debug!("audio poll: {e}");
                }
            }
            Ok(s) => {
                errors = 0;
                audio_route::on_tick(&ctx, &mut triggers, &s);
                if last.as_ref() != Some(&s) {
                    if last.as_ref().map(|l| &l.devices) != Some(&s.devices) {
                        audio_route::on_devices(&ctx, &mut switcher, &s.devices);
                    }
                    ctx.hub().publish("audio", &s);
                    last = Some(s);
                }
            }
        }
        let wait = if ctx.hub().receiver_count() > 0 {
            Duration::from_secs(1)
        } else if audio_route::AutoSwitch::load(&ctx).any_enabled() {
            Duration::from_secs(2) // notice headphones connecting promptly
        } else {
            Duration::from_secs(10)
        };
        match rx.recv_timeout(wait) {
            Ok(()) => while rx.try_recv().is_ok() {},
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }
    }
}

pub(crate) async fn current(ctx: &Ctx) -> ApiResult<AudioState> {
    if let Some(v) = ctx.hub().latest("audio") {
        if let Ok(s) = serde_json::from_value::<Value>((*v).clone()) {
            // Cached topic is authoritative enough for relative changes.
            let vol = s.get("volume").and_then(|x| x.as_f64()).unwrap_or(0.0) as f32;
            let muted = s.get("muted").and_then(|x| x.as_bool()).unwrap_or(false);
            let mic_muted = s.get("mic_muted").and_then(|x| x.as_bool());
            return Ok(AudioState { volume: vol, muted, mic_muted, ..Default::default() });
        }
    }
    blocking(platform::audio_state).await
}

pub async fn set_volume(ctx: &Ctx, value: Option<f64>, delta: Option<f64>) -> ApiResult<f32> {
    let v = match (value, delta) {
        (Some(v), _) => v as f32,
        (None, Some(d)) => current(ctx).await?.volume + d as f32,
        _ => return Err(ApiError::bad("value (0..1) or delta required")),
    };
    let v = v.clamp(0.0, 1.0);
    blocking(move || platform::set_volume(v)).await?;
    poke();
    Ok(v)
}

pub async fn set_mute(ctx: &Ctx, muted: Option<bool>) -> ApiResult<bool> {
    let m = match muted {
        Some(m) => m,
        None => !current(ctx).await?.muted,
    };
    blocking(move || platform::set_mute(m)).await?;
    poke();
    Ok(m)
}

pub async fn set_mic_mute(ctx: &Ctx, muted: Option<bool>) -> ApiResult<bool> {
    let m = match muted {
        Some(m) => m,
        None => !current(ctx).await?.mic_muted.unwrap_or(false),
    };
    blocking(move || platform::set_mic_mute(m)).await?;
    poke();
    Ok(m)
}

#[derive(Deserialize, Default)]
struct VolBody {
    value: Option<f64>,
    delta: Option<f64>,
}
#[derive(Deserialize, Default)]
struct MuteBody {
    muted: Option<bool>,
}
#[derive(Deserialize)]
struct DeviceBody {
    id: String,
}
#[derive(Deserialize)]
struct SessionBody {
    id: String,
    volume: Option<f64>,
    muted: Option<bool>,
}

pub async fn set_session(ctx: &Ctx, id: String, volume: Option<f64>, muted: Option<bool>) -> ApiResult<platform::AudioSession> {
    if volume.is_none() && muted.is_none() {
        return Err(ApiError::bad("volume (0..1) or muted required"));
    }
    let s = blocking(move || platform::set_session(&id, volume.map(|v| v as f32), muted)).await?;
    poke();
    let _ = ctx;
    Ok(s)
}

async fn post_session(State(ctx): State<Ctx>, Json(b): Json<SessionBody>) -> ApiResult<Json<Value>> {
    let s = set_session(&ctx, b.id, b.volume, b.muted).await?;
    Ok(Json(json!({ "ok": true, "session": s })))
}

async fn get_state(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let s = blocking(platform::audio_state).await?;
    let _ = &ctx;
    Ok(Json(serde_json::to_value(s)?))
}

async fn post_volume(State(ctx): State<Ctx>, Json(b): Json<VolBody>) -> ApiResult<Json<Value>> {
    let v = set_volume(&ctx, b.value, b.delta).await?;
    Ok(Json(json!({ "ok": true, "volume": v })))
}

async fn post_mute(State(ctx): State<Ctx>, b: Option<Json<MuteBody>>) -> ApiResult<Json<Value>> {
    let m = set_mute(&ctx, b.and_then(|b| b.0.muted)).await?;
    Ok(Json(json!({ "ok": true, "muted": m })))
}

async fn post_mic_mute(State(ctx): State<Ctx>, b: Option<Json<MuteBody>>) -> ApiResult<Json<Value>> {
    let m = set_mic_mute(&ctx, b.and_then(|b| b.0.muted)).await?;
    Ok(Json(json!({ "ok": true, "mic_muted": m })))
}

async fn post_device(State(ctx): State<Ctx>, Json(b): Json<DeviceBody>) -> ApiResult<Json<Value>> {
    let id = b.id.clone();
    blocking(move || platform::set_default_output(&id)).await?;
    MANUAL.store(true, Ordering::Relaxed);
    poke();
    ctx.timeline().info("audio", "Default audio device changed");
    Ok(Json(json!({ "ok": true })))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("audio", cfg!(any(windows, target_os = "macos")));
    let (tx, rx) = mpsc::channel();
    *POKE.lock() = Some(tx);
    let c = ctx.clone();
    let _ = std::thread::Builder::new().name("ao-audio".into()).spawn(move || poll_loop(c, rx));

    let a = ctx.actions();
    a.register(
        spec("audio.set_volume", "Set the computer's volume").args(json!({ "value": "0..1 (optional)", "delta": "-1..1 relative (optional)" })),
        |c, a: Value| async move {
            let v = set_volume(&c, a.get("value").and_then(|x| x.as_f64()), a.get("delta").and_then(|x| x.as_f64())).await?;
            Ok(json!({ "volume": v }))
        },
    );
    a.register(spec("audio.mute", "Mute or unmute the speakers").args(json!({ "muted": "bool (omit to toggle)" })), |c, a: Value| async move {
        let m = set_mute(&c, a.get("muted").and_then(|x| x.as_bool())).await?;
        Ok(json!({ "muted": m }))
    });
    a.register(spec("audio.mic_mute", "Mute or unmute the microphone").args(json!({ "muted": "bool (omit to toggle)" })), |c, a: Value| async move {
        let m = set_mic_mute(&c, a.get("muted").and_then(|x| x.as_bool())).await?;
        Ok(json!({ "mic_muted": m }))
    });
    a.register(
        spec("audio.set_app_volume", "Set or mute one app's volume (volume mixer)")
            .args(json!({ "id": "session id from the audio topic", "app": "or part of the app name (e.g. spotify)", "volume": "0..1 (optional)", "muted": "bool (optional)" })),
        |c, a: Value| async move {
            let id = match a.get("id").and_then(|x| x.as_str()) {
                Some(id) => id.to_string(),
                None => {
                    let app = a.get("app").and_then(|x| x.as_str()).ok_or_else(|| ApiError::bad("id or app required"))?.to_lowercase();
                    let s = blocking(platform::audio_state).await?;
                    s.sessions
                        .iter()
                        .find(|x| x.name.to_lowercase().contains(&app) || x.app.to_lowercase().contains(&app))
                        .map(|x| x.id.clone())
                        .ok_or_else(|| ApiError::NotFound(format!("no app playing audio matches {app}")))?
                }
            };
            let s = set_session(&c, id, a.get("volume").and_then(|x| x.as_f64()), a.get("muted").and_then(|x| x.as_bool())).await?;
            Ok(json!({ "session": s }))
        },
    );
    a.register(spec("audio.set_device", "Switch the default audio device").args(json!({ "id": "device id from the audio topic", "name": "or part of the device name" })), |c, a: Value| async move {
        let id = match a.get("id").and_then(|x| x.as_str()) {
            Some(id) => id.to_string(),
            None => {
                let name = a.get("name").and_then(|x| x.as_str()).ok_or_else(|| ApiError::bad("id or name required"))?.to_lowercase();
                let s = blocking(platform::audio_state).await?;
                s.devices.iter().find(|d| d.name.to_lowercase().contains(&name)).map(|d| d.id.clone()).ok_or_else(|| ApiError::NotFound(format!("audio device {name}")))?
            }
        };
        blocking(move || platform::set_default_output(&id)).await?;
        MANUAL.store(true, Ordering::Relaxed);
        poke();
        let _ = &c;
        Ok(json!({ "ok": true }))
    });
    audio_route::start(ctx);
}

pub fn routes() -> ModRouter {
    Router::new()
        .merge(audio_route::routes())
        .route("/audio", get(get_state))
        .route("/audio/volume", post(post_volume))
        .route("/audio/mute", post(post_mute))
        .route("/audio/mic-mute", post(post_mic_mute))
        .route("/audio/device", post(post_device))
        .route("/audio/session", post(post_session))
}
