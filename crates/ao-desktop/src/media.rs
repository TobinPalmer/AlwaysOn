//! `media` topic + transport controls, shuffle / repeat, sleep timer, and opening Spotify
//! URIs. Spotify library browse / search / like need the Spotify Web API (OAuth), which
//! AlwaysOn has no credentials for: those endpoints answer 501 (caps `media_library`,
//! `media_like` false).

use crate::platform::{self, MediaCmd, MediaState, RepeatMode};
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
use std::sync::atomic::{AtomicU64, Ordering};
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
/// Sleep timer: when it fires (epoch ms), plus a generation so a replaced timer is a no-op.
static SLEEP_ENDS: Mutex<Option<i64>> = Mutex::new(None);
static SLEEP_GEN: AtomicU64 = AtomicU64::new(0);
/// Longest sleep timer (10 h), as in the UI.
const SLEEP_MAX_MIN: f64 = 600.0;

pub(crate) fn poke() {
    if let Some(tx) = POKE.lock().as_ref() {
        let _ = tx.send(());
    }
}

fn track_key(s: &MediaState) -> String {
    format!("{}\u{1}{}\u{1}{}\u{1}{}", s.app_id, s.title, s.artist, s.album)
}

fn to_json(s: Option<&MediaState>) -> Value {
    let Some(s) = s else {
        return json!({ "active": false, "playing": false, "title": "", "artist": "", "album": "", "app": "", "sleep_ends_ms": *SLEEP_ENDS.lock() });
    };
    let mut v = serde_json::to_value(s).unwrap_or_default();
    let art = ART.lock();
    let art_url = art.as_ref().filter(|a| a.key == track_key(s)).map(|a| format!("/api/v1/media/artwork?v={}", a.version));
    if let Some(o) = v.as_object_mut() {
        o.insert("active".into(), json!(true));
        o.insert("artwork_url".into(), json!(art_url));
        o.insert("position_ts".into(), json!(ao_core::now_ms()));
        // Always present (null = off) so clients know the sleep timer is available.
        o.insert("sleep_ends_ms".into(), json!(*SLEEP_ENDS.lock()));
        // Known once the lyrics were looked up (GET /media/lyrics); absent = unknown.
        if let Some(h) = crate::lyrics::known(&s.title, &s.artist) {
            o.insert("has_lyrics".into(), json!(h));
        }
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
    let media = cfg!(any(windows, target_os = "macos"));
    ctx.set_cap("media", media);
    ctx.set_cap("media_sleep", media);
    ctx.set_cap("media_lyrics", media);
    ctx.set_cap("media_like", false);
    ctx.set_cap("media_library", false);
    ctx.set_cap("media_play_uri", cfg!(any(windows, target_os = "macos")));
    if !cfg!(any(windows, target_os = "macos")) {
        let c = ctx.clone();
        tokio::task::spawn_blocking(move || c.set_cap("media_play_uri", ao_core::cmd::which("xdg-open")));
    }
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
    ctx.actions().register(spec("media.shuffle", "Shuffle on/off").args(json!({ "on": "bool? (omit to toggle)" })), |c, a: Value| async move {
        let on = a.get("on").and_then(Value::as_bool);
        set_shuffle(&c, on).await.map(|s| json!({ "ok": true, "shuffle": s }))
    });
    ctx.actions().register(spec("media.repeat", "Set repeat mode").args(json!({ "mode": "off|all|one" })), |_c, a: Value| async move {
        let mode = parse_repeat(a.get("mode").and_then(Value::as_str))?;
        set_repeat(mode).await.map(|m| json!({ "ok": true, "repeat": m }))
    });
    ctx.actions().register(spec("media.sleep_timer", "Sleep timer").args(json!({ "minutes": "number? (omit / 0 = cancel)" })), |c, a: Value| async move {
        Ok(set_sleep(&c, a.get("minutes").and_then(Value::as_f64)))
    });
    ctx.actions().register(
        spec("media.play_uri", "Play from Spotify").args(json!({ "uri": "string? (spotify: URI or open.spotify.com link)", "context_uri": "string?", "shuffle": "bool?" })),
        |c, a: Value| async move {
            let b: PlayBody = serde_json::from_value(a).map_err(|e| ApiError::bad(e.to_string()))?;
            play_uri(&c, b).await
        },
    );
}

// ------------------------------------------------------------------ shuffle / repeat

async fn set_shuffle(ctx: &Ctx, on: Option<bool>) -> ApiResult<bool> {
    let on = match on {
        Some(on) => on,
        None => {
            let cur = ctx.hub().latest("media").and_then(|v| v.get("shuffle").and_then(Value::as_bool));
            let cur = match cur {
                Some(c) => Some(c),
                None => blocking(platform::media_state).await?.and_then(|s| s.shuffle),
            };
            !cur.ok_or_else(|| ApiError::unsupported("the current player doesn't expose shuffle"))?
        }
    };
    blocking(move || platform::media_command(MediaCmd::Shuffle(on))).await?;
    poke();
    Ok(on)
}

fn parse_repeat(mode: Option<&str>) -> ApiResult<RepeatMode> {
    mode.and_then(RepeatMode::parse).ok_or_else(|| ApiError::bad("mode must be off, all or one"))
}

async fn set_repeat(mode: RepeatMode) -> ApiResult<RepeatMode> {
    blocking(move || platform::media_command(MediaCmd::Repeat(mode))).await?;
    poke();
    Ok(mode)
}

// ------------------------------------------------------------------ sleep timer

/// Start (or replace / cancel with `None`/`<= 0`) the sleep timer: pause playback after
/// `minutes` (fractional allowed, capped at 10 h). Returns `{ok, sleep_ends_ms}`.
fn set_sleep(ctx: &Ctx, minutes: Option<f64>) -> Value {
    let gen = SLEEP_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let minutes = minutes.filter(|m| m.is_finite() && *m > 0.0).map(|m| m.min(SLEEP_MAX_MIN));
    let ends = minutes.map(|m| ao_core::now_ms() + (m * 60_000.0) as i64);
    let had = std::mem::replace(&mut *SLEEP_ENDS.lock(), ends).is_some();
    match minutes {
        Some(m) => {
            ctx.timeline().info("media", format!("Sleep timer set for {}", crate::util::fmt_duration(Duration::from_secs_f64(m * 60.0))));
            let c = ctx.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs_f64(m * 60.0)).await;
                if SLEEP_GEN.load(Ordering::SeqCst) != gen {
                    return;
                }
                *SLEEP_ENDS.lock() = None;
                let r = blocking(|| platform::media_command(MediaCmd::Pause)).await;
                match r {
                    Ok(()) => c.timeline().info("media", "Sleep timer: paused playback"),
                    Err(e) => c.timeline().warn("media", format!("Sleep timer couldn't pause playback: {e}")),
                }
                poke();
            });
        }
        None if had => ctx.timeline().info("media", "Sleep timer cancelled"),
        None => {}
    }
    poke();
    json!({ "ok": true, "sleep_ends_ms": ends })
}

// ------------------------------------------------------------------ Spotify URIs

const SPOTIFY_KINDS: &[&str] = &["track", "album", "playlist", "artist", "episode", "show", "user", "collection", "genre", "search"];

/// `spotify:track:ID`, `spotify:user:U:playlist:P`, or an `https://open.spotify.com/(intl-xx/)track/ID?si=…`
/// link → canonical `spotify:` URI. `None` for anything else.
fn parse_spotify_uri(s: &str) -> Option<String> {
    let s = s.trim();
    let uri = if let Some(rest) = s.strip_prefix("spotify:") {
        format!("spotify:{rest}")
    } else {
        let rest = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://"))?;
        let rest = rest.strip_prefix("open.spotify.com/")?;
        let path = rest.split(['?', '#']).next().unwrap_or_default();
        let segs: Vec<&str> = path.split('/').filter(|x| !x.is_empty()).skip_while(|x| x.starts_with("intl-") || *x == "embed").collect();
        if segs.is_empty() {
            return None;
        }
        format!("spotify:{}", segs.join(":"))
    };
    let parts: Vec<&str> = uri.split(':').collect();
    let ok = uri.len() <= 256
        && parts.len() >= 3
        && parts.iter().all(|p| !p.is_empty())
        && SPOTIFY_KINDS.contains(&parts[1])
        && uri.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '_' | '-' | '.'));
    ok.then_some(uri)
}

#[derive(Deserialize, Default)]
struct PlayBody {
    uri: Option<String>,
    context_uri: Option<String>,
    shuffle: Option<bool>,
}

/// No URI = plain resume. Otherwise hand the URI to the Spotify app (URI handler), which
/// opens it; whether it starts playing is up to Spotify. `shuffle` is applied best-effort
/// through the media session once Spotify has had a moment to switch.
async fn play_uri(ctx: &Ctx, b: PlayBody) -> ApiResult<Value> {
    let target = b.uri.as_deref().filter(|u| !u.trim().is_empty()).or(b.context_uri.as_deref().filter(|u| !u.trim().is_empty()));
    let Some(target) = target else {
        run("play", None).await?;
        return Ok(json!({ "ok": true }));
    };
    let uri = parse_spotify_uri(target).ok_or_else(|| ApiError::bad("uri must be a spotify: URI or an open.spotify.com link"))?;
    crate::misc::open_url(&uri).await?;
    ctx.timeline().info("media", format!("Opened {uri} in Spotify"));
    if let Some(on) = b.shuffle {
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            let _ = blocking(move || platform::media_command(MediaCmd::Shuffle(on))).await;
            poke();
        });
    }
    poke();
    Ok(json!({ "ok": true, "opened": uri, "playing": null, "context": null }))
}

// ------------------------------------------------------------------ HTTP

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

#[derive(Deserialize, Default)]
struct ShuffleBody {
    on: Option<bool>,
}

async fn post_shuffle(State(ctx): State<Ctx>, body: Option<Json<ShuffleBody>>) -> ApiResult<Json<Value>> {
    let s = set_shuffle(&ctx, body.and_then(|b| b.0.on)).await?;
    Ok(Json(json!({ "ok": true, "shuffle": s })))
}

#[derive(Deserialize, Default)]
struct RepeatBody {
    mode: Option<String>,
}

async fn post_repeat(body: Option<Json<RepeatBody>>) -> ApiResult<Json<Value>> {
    let mode = parse_repeat(body.as_ref().and_then(|b| b.0.mode.as_deref()))?;
    let m = set_repeat(mode).await?;
    Ok(Json(json!({ "ok": true, "repeat": m })))
}

#[derive(Deserialize, Default)]
struct SleepBody {
    minutes: Option<f64>,
}

async fn post_sleep(State(ctx): State<Ctx>, body: Option<Json<SleepBody>>) -> Json<Value> {
    Json(set_sleep(&ctx, body.and_then(|b| b.0.minutes)))
}

async fn post_like() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported("liking songs needs a Spotify account connection (Spotify Web API), which AlwaysOn doesn't have"))
}

async fn library() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported("browsing the Spotify library needs a Spotify account connection (Spotify Web API), which AlwaysOn doesn't have"))
}

async fn post_play(State(ctx): State<Ctx>, body: Option<Json<PlayBody>>) -> ApiResult<Json<Value>> {
    play_uri(&ctx, body.map(|b| b.0).unwrap_or_default()).await.map(Json)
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
        .route("/media/lyrics", get(crate::lyrics::get_lyrics))
        .route("/media/shuffle", post(post_shuffle))
        .route("/media/repeat", post(post_repeat))
        .route("/media/sleep", post(post_sleep))
        .route("/media/like", post(post_like))
        .route("/media/play", post(post_play))
        .route("/media/library", get(library))
        .route("/media/library/list", get(library))
        .route("/media/library/search", get(library))
        .route("/media/{cmd}", post(command))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spotify_uris() {
        assert_eq!(parse_spotify_uri("spotify:track:4uLU6hMCjMI75M1A2tKUQC").as_deref(), Some("spotify:track:4uLU6hMCjMI75M1A2tKUQC"));
        assert_eq!(parse_spotify_uri(" spotify:user:tobin:playlist:37i9dQZF1DX ").as_deref(), Some("spotify:user:tobin:playlist:37i9dQZF1DX"));
        assert_eq!(parse_spotify_uri("spotify:collection:tracks").as_deref(), Some("spotify:collection:tracks"));
        assert_eq!(parse_spotify_uri("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc123").as_deref(), Some("spotify:track:4uLU6hMCjMI75M1A2tKUQC"));
        assert_eq!(parse_spotify_uri("https://open.spotify.com/intl-de/album/1DFixLWuPkv3KT3TnV35m3#x").as_deref(), Some("spotify:album:1DFixLWuPkv3KT3TnV35m3"));
        assert_eq!(parse_spotify_uri("https://open.spotify.com/embed/playlist/37i9dQZF1DX").as_deref(), Some("spotify:playlist:37i9dQZF1DX"));
        assert_eq!(parse_spotify_uri("spotify:track"), None);
        assert_eq!(parse_spotify_uri("spotify:evil:x"), None);
        assert_eq!(parse_spotify_uri("spotify:track:a b"), None);
        assert_eq!(parse_spotify_uri("spotify:track:x\"&calc"), None);
        assert_eq!(parse_spotify_uri("https://evil.com/track/x"), None);
        assert_eq!(parse_spotify_uri("https://open.spotify.com/"), None);
        assert_eq!(parse_spotify_uri("file:///c:/x"), None);
    }

    #[test]
    fn repeat_modes() {
        assert_eq!(parse_repeat(Some("one")).unwrap(), RepeatMode::One);
        assert_eq!(parse_repeat(Some("all")).unwrap(), RepeatMode::All);
        assert_eq!(parse_repeat(Some("OFF")).unwrap(), RepeatMode::Off);
        assert!(parse_repeat(Some("sometimes")).is_err());
        assert!(parse_repeat(None).is_err());
        assert_eq!(serde_json::to_value(RepeatMode::All).unwrap(), json!("all"));
    }
}
