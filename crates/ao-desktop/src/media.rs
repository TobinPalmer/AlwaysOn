//! `media` topic + transport controls.

use crate::platform::{self, MediaCmd, MediaState};
use crate::util::blocking;
use ao_core::actions::spec;
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::mpsc;
use std::time::Duration;

struct Art {
    key: String,
    version: String,
    bytes: bytes::Bytes,
    ct: String,
}

static ART: Mutex<Option<Art>> = Mutex::new(None);
static POKE: Mutex<Option<mpsc::Sender<()>>> = Mutex::new(None);

fn poke() {
    if let Some(tx) = POKE.lock().as_ref() {
        let _ = tx.send(());
    }
}

fn track_key(s: &MediaState) -> String {
    format!("{}\u{1}{}\u{1}{}\u{1}{}", s.app_id, s.title, s.artist, s.album)
}

fn to_json(s: Option<&MediaState>) -> Value {
    let Some(s) = s else {
        return json!({ "active": false, "playing": false, "title": "", "artist": "", "album": "", "app": "" });
    };
    let mut v = serde_json::to_value(s).unwrap_or_default();
    let art = ART.lock();
    let art_url = art.as_ref().filter(|a| a.key == track_key(s)).map(|a| format!("/api/v1/media/artwork?v={}", a.version));
    if let Some(o) = v.as_object_mut() {
        o.insert("active".into(), json!(true));
        o.insert("artwork_url".into(), json!(art_url));
        o.insert("position_ts".into(), json!(ao_core::now_ms()));
    }
    v
}

fn fetch_art(key: &str) {
    match platform::media_artwork() {
        Ok(Some((b, ct))) if !b.is_empty() => {
            let version = format!("{:x}", crate::util::quick_hash(&b) & 0xffff_ffff);
            *ART.lock() = Some(Art { key: key.to_string(), version, bytes: b.into(), ct });
        }
        _ => {}
    }
}

/// Blocking poll loop on its own thread (WinRT calls are synchronous `.join()`s).
fn poll_loop(ctx: Ctx, rx: mpsc::Receiver<()>) {
    let mut last_cmp: Option<Value> = None; // published state minus position
    let mut last_pos: Option<(f64, i64, bool)> = None; // (pos, ts, playing)
    let mut art_tries = 0u32;
    let mut art_for = String::new();
    let mut errors = 0u32;
    loop {
        match platform::media_state() {
            Err(ApiError::Unsupported(_)) => {
                ctx.set_cap("media", false);
                return;
            }
            Err(e) => {
                errors += 1;
                if errors == 1 || errors.is_multiple_of(60) {
                    tracing::debug!("media poll: {e}");
                }
            }
            Ok(state) => {
                errors = 0;
                if let Some(s) = &state {
                    let key = track_key(s);
                    let have = ART.lock().as_ref().map(|a| a.key == key).unwrap_or(false);
                    if key != art_for {
                        art_for = key.clone();
                        art_tries = 0;
                    }
                    // Players often attach the thumbnail a moment after the title changes.
                    if !have && s.has_artwork && art_tries < 6 {
                        art_tries += 1;
                        fetch_art(&key);
                    }
                }
                let v = to_json(state.as_ref());
                let mut cmp = v.clone();
                if let Some(o) = cmp.as_object_mut() {
                    o.remove("position_s");
                    o.remove("position_ts");
                }
                let now = ao_core::now_ms();
                let pos = state.as_ref().and_then(|s| s.position_s);
                let jumped = match (pos, last_pos) {
                    (Some(p), Some((lp, lts, playing))) => {
                        let expected = if playing { lp + (now - lts) as f64 / 1000.0 } else { lp };
                        (p - expected).abs() > 2.0
                    }
                    (a, b) => a.is_some() != b.is_some(),
                };
                if last_cmp.as_ref() != Some(&cmp) || jumped {
                    ctx.hub().publish("media", &v);
                    last_cmp = Some(cmp);
                    last_pos = pos.map(|p| (p, now, state.as_ref().map(|s| s.playing).unwrap_or(false)));
                }
            }
        }
        let active = ctx.hub().receiver_count() > 0;
        let wait = if active { Duration::from_secs(1) } else { Duration::from_secs(5) };
        match rx.recv_timeout(wait) {
            Ok(()) => {
                // Let the player apply the command before re-reading.
                std::thread::sleep(Duration::from_millis(250));
                while rx.try_recv().is_ok() {}
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }
    }
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("media", cfg!(any(windows, target_os = "macos")));
    let (tx, rx) = mpsc::channel();
    *POKE.lock() = Some(tx);
    let c = ctx.clone();
    let _ = std::thread::Builder::new().name("ao-media".into()).spawn(move || poll_loop(c, rx));

    for (id, title) in [
        ("media.play", "Resume media playback"),
        ("media.pause", "Pause media playback"),
        ("media.toggle", "Play/pause media"),
        ("media.next", "Skip to the next track"),
        ("media.previous", "Go to the previous track"),
    ] {
        let cmd = id.trim_start_matches("media.").to_string();
        ctx.actions().register(spec(id, title), move |_c, _a| {
            let cmd = cmd.clone();
            async move { run(&cmd, None).await.map(|_| json!({ "ok": true })) }
        });
    }
    ctx.actions().register(
        spec("media.seek", "Seek the current track").args(json!({ "position_s": "number (seconds)" })),
        |_c, a: Value| async move {
            let p = a.get("position_s").and_then(|v| v.as_f64()).ok_or_else(|| ApiError::bad("position_s required"))?;
            run("seek", Some(p)).await.map(|_| json!({ "ok": true }))
        },
    );
}

async fn run(cmd: &str, position: Option<f64>) -> ApiResult<()> {
    let c = match cmd {
        "play" => MediaCmd::Play,
        "pause" => MediaCmd::Pause,
        "toggle" | "play_pause" | "playpause" => MediaCmd::Toggle,
        "next" => MediaCmd::Next,
        "previous" | "prev" => MediaCmd::Previous,
        "seek" => MediaCmd::Seek(position.ok_or_else(|| ApiError::bad("position_s required"))?),
        other => return Err(ApiError::NotFound(format!("media command {other}"))),
    };
    blocking(move || platform::media_command(c)).await?;
    poke();
    Ok(())
}

#[derive(Deserialize, Default)]
struct CmdBody {
    position_s: Option<f64>,
}

async fn command(Path(cmd): Path<String>, body: Option<Json<CmdBody>>) -> ApiResult<Json<Value>> {
    run(&cmd, body.and_then(|b| b.0.position_s)).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn state(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    if let Some(v) = ctx.hub().latest("media") {
        return Ok(Json((*v).clone()));
    }
    let s = blocking(platform::media_state).await?;
    Ok(Json(to_json(s.as_ref())))
}

async fn artwork() -> ApiResult<Response> {
    let cached = ART.lock().as_ref().map(|a| (a.bytes.clone(), a.ct.clone()));
    let (bytes, ct) = match cached {
        Some(x) => x,
        None => {
            let (b, ct) = blocking(platform::media_artwork).await?.ok_or_else(|| ApiError::NotFound("artwork".into()))?;
            (bytes::Bytes::from(b), ct)
        }
    };
    Ok(([(header::CONTENT_TYPE, ct), (header::CACHE_CONTROL, "private, max-age=86400".into())], bytes).into_response())
}

pub fn routes() -> ModRouter {
    Router::new()
        .route("/media", get(state))
        .route("/media/artwork", get(artwork))
        .route("/media/{cmd}", post(command))
}
