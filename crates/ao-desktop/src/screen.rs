//! Screen: monitor list, screenshots, live JPEG stream (WS `/stream/screen`) and remote
//! control (WS `/stream/input`, `POST /input/*`). Topic `screen` {active, viewers, controllers}.

use crate::input::{self, Btn, Cmd, Dir, InputMsg};
use crate::platform::{self, Monitor, UiElement};
use crate::stream::{pump, Incoming, Msg};
use crate::util::{blocking, caller_name, fmt_duration, ViewerGuard};
use ao_core::actions::spec;
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{Query, RawQuery, State};
use axum::http::{header, HeaderMap};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine;
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

fn ensure_supported() -> ApiResult<()> {
    if cfg!(any(windows, target_os = "macos")) {
        Ok(())
    } else {
        Err(ApiError::unsupported("screen capture is only implemented on Windows"))
    }
}

// ------------------------------------------------------------------------------ screenshots

async fn get_monitors() -> ApiResult<Json<Value>> {
    let m = blocking(platform::monitors).await?;
    Ok(Json(json!({ "monitors": m })))
}

#[derive(Deserialize, Default)]
struct ShotQuery {
    monitor: Option<usize>,
    scale: Option<f32>,
    quality: Option<u8>,
    max_width: Option<u32>,
    client: Option<String>,
}

fn shot(monitor: usize, scale: f32, max_w: u32, q: u8) -> ApiResult<(Vec<u8>, u32, u32)> {
    let mut cap = platform::screen_capturer(monitor)?;
    let f = cap.capture()?.scaled(scale, max_w);
    let jpg = f.jpeg(q)?;
    Ok((jpg, f.width, f.height))
}

async fn get_shot(State(ctx): State<Ctx>, headers: HeaderMap, RawQuery(raw): RawQuery, Query(q): Query<ShotQuery>) -> ApiResult<Response> {
    ensure_supported()?;
    let who = caller_name(&ctx, &headers, raw.as_deref(), q.client.as_deref());
    let (m, s, w, qual) = (q.monitor.unwrap_or(0), q.scale.unwrap_or(1.0), q.max_width.unwrap_or(0), q.quality.unwrap_or(80));
    let (jpg, _, _) = blocking(move || shot(m, s, w, qual)).await?;
    ctx.timeline().info("screen", format!("Screenshot taken from {who}"));
    Ok(([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "no-store")], jpg).into_response())
}

// ------------------------------------------------------------------------------ stream

#[derive(Clone, Debug)]
struct Params {
    fps: f32,
    scale: f32,
    quality: u8,
    max_width: u32,
    monitor: usize,
}

#[derive(Deserialize, Default)]
struct StreamQuery {
    fps: Option<f32>,
    scale: Option<f32>,
    quality: Option<u8>,
    max_width: Option<u32>,
    monitor: Option<usize>,
    client: Option<String>,
}

#[derive(Deserialize)]
struct ConfigMsg {
    #[serde(rename = "type")]
    kind: String,
    fps: Option<f32>,
    scale: Option<f32>,
    quality: Option<u8>,
    max_width: Option<u32>,
    monitor: Option<usize>,
}

impl Params {
    fn apply(&mut self, fps: Option<f32>, scale: Option<f32>, quality: Option<u8>, max_width: Option<u32>, monitor: Option<usize>) {
        if let Some(f) = fps {
            self.fps = f.clamp(0.5, 30.0);
        }
        if let Some(s) = scale {
            self.scale = s.clamp(0.1, 1.0);
        }
        if let Some(q) = quality {
            self.quality = q.clamp(20, 95);
        }
        if let Some(w) = max_width {
            self.max_width = if w == 0 { 0 } else { w.clamp(320, 3840) };
        }
        if let Some(m) = monitor {
            self.monitor = m;
        }
    }
}

/// Capture loop for one viewer (dedicated thread). Frames go through a 1-slot channel: if the
/// client hasn't taken the previous frame yet, the new one is dropped and quality backs off.
fn capture_loop(params: Arc<Mutex<Params>>, stop: Arc<AtomicBool>, tx: mpsc::Sender<Msg>) {
    let mut cur_monitor = usize::MAX;
    let mut cap: Option<Box<dyn platform::ScreenCapturer>> = None;
    let mut last_hash = 0u64;
    let mut last_sent = Instant::now() - Duration::from_secs(10);
    let mut last_dims = (0u32, 0u32);
    let mut quality_adj: i32 = 0; // ≤ 0, applied to the requested quality
    let mut ok_streak = 0u32;
    let mut err_reported = false;
    while !stop.load(Ordering::Relaxed) && !tx.is_closed() {
        let p = params.lock().clone();
        let t0 = Instant::now();
        let interval = Duration::from_secs_f32(1.0 / p.fps.max(0.5));

        if cap.is_none() || p.monitor != cur_monitor {
            match platform::screen_capturer(p.monitor) {
                Ok(c) => {
                    cur_monitor = p.monitor;
                    let mons = platform::monitors().unwrap_or_default();
                    let _ = tx.blocking_send(Msg::Info(json!({ "type": "monitor", "monitor": c.monitor(), "monitors": mons })));
                    cap = Some(c);
                    last_hash = 0;
                    last_dims = (0, 0);
                }
                Err(e) => {
                    let _ = tx.blocking_send(Msg::Info(json!({ "type": "status", "error": e.to_string() })));
                    if p.monitor != 0 {
                        params.lock().monitor = 0;
                    } else {
                        std::thread::sleep(Duration::from_secs(1));
                    }
                    continue;
                }
            }
        }
        let c = cap.as_mut().unwrap();
        match c.capture() {
            Err(e) => {
                if !err_reported {
                    let _ = tx.blocking_send(Msg::Info(json!({ "type": "status", "error": e.to_string() })));
                    err_reported = true;
                }
                std::thread::sleep(Duration::from_millis(500));
                continue;
            }
            Ok(full) => {
                if err_reported {
                    let _ = tx.blocking_send(Msg::Info(json!({ "type": "status", "error": null })));
                    err_reported = false;
                }
                let f = full.scaled(p.scale, p.max_width);
                if (f.width, f.height) != last_dims {
                    last_dims = (f.width, f.height);
                    let _ = tx.blocking_send(Msg::Info(json!({ "type": "info", "width": f.width, "height": f.height, "monitor": c.monitor() })));
                }
                let h = crate::util::quick_hash(&f.bgra);
                // Skip identical frames, but refresh every 2 s so late joiners / lossy links recover.
                if h != last_hash || last_sent.elapsed() > Duration::from_secs(2) {
                    let q = (p.quality as i32 + quality_adj).clamp(25, 95) as u8;
                    if let Ok(jpg) = f.jpeg(q) {
                        match tx.try_send(Msg::Frame(jpg.into())) {
                            Ok(()) => {
                                last_hash = h;
                                last_sent = Instant::now();
                                ok_streak += 1;
                                if ok_streak >= 10 && quality_adj < 0 {
                                    quality_adj += 5;
                                    ok_streak = 0;
                                }
                            }
                            Err(mpsc::error::TrySendError::Full(_)) => {
                                // Client is behind: back off quality, try again next tick.
                                ok_streak = 0;
                                quality_adj = (quality_adj - 10).max(-50);
                            }
                            Err(mpsc::error::TrySendError::Closed(_)) => break,
                        }
                    }
                }
            }
        }
        let spent = t0.elapsed();
        if spent < interval {
            std::thread::sleep(interval - spent);
        }
    }
}

fn mpsc_stream(rx: mpsc::Receiver<Msg>) -> impl futures::Stream<Item = Msg> + Unpin {
    Box::pin(futures::stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|m| (m, rx)) }))
}

async fn ws_screen(
    State(ctx): State<Ctx>,
    ws: WebSocketUpgrade,
    headers: HeaderMap,
    RawQuery(raw): RawQuery,
    Query(q): Query<StreamQuery>,
) -> ApiResult<Response> {
    ensure_supported()?;
    let who = caller_name(&ctx, &headers, raw.as_deref(), q.client.as_deref());
    let mut p = Params { fps: 12.0, scale: 1.0, quality: 60, max_width: 1280, monitor: 0 };
    p.apply(q.fps, q.scale, q.quality, q.max_width, q.monitor);
    Ok(ws.on_upgrade(move |socket| async move {
        let params = Arc::new(Mutex::new(p));
        let stop = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel::<Msg>(1);
        {
            let (params, stop) = (params.clone(), stop.clone());
            let spawned = std::thread::Builder::new().name("ao-screen".into()).spawn(move || {
                #[cfg(windows)]
                platform::thread_dpi_aware();
                capture_loop(params, stop, tx)
            });
            if spawned.is_err() {
                return;
            }
        }
        let first = !crate::util::has_viewers("screen", "view");
        let guard = ViewerGuard::new(&ctx, "screen", "view", &who);
        if first {
            ctx.notify_desktop("Screen is being viewed", &format!("Viewed remotely from {who}"));
        }
        ctx.timeline().warn("screen", format!("Screen viewing started from {who}"));
        let started = Instant::now();
        let pp = params.clone();
        pump(socket, mpsc_stream(rx), move |m| {
            if let Incoming::Text(t) = m {
                if let Ok(c) = serde_json::from_str::<ConfigMsg>(&t) {
                    if c.kind == "config" {
                        pp.lock().apply(c.fps, c.scale, c.quality, c.max_width, c.monitor);
                    }
                }
            }
            true
        })
        .await;
        stop.store(true, Ordering::SeqCst);
        drop(guard);
        ctx.timeline().info("screen", format!("Screen viewing ended ({who}, {})", fmt_duration(started.elapsed())));
    }))
}

// ------------------------------------------------------------------------------ remote input

#[derive(Deserialize, Default)]
struct InputQuery {
    monitor: Option<usize>,
    client: Option<String>,
}

struct InputSession {
    monitors: Vec<Monitor>,
    index: usize,
    held_buttons: HashSet<Btn>,
    held_keys: HashSet<String>,
}

impl InputSession {
    fn monitor(&self) -> Option<&Monitor> {
        self.monitors.get(self.index).or_else(|| self.monitors.first())
    }

    fn handle(&mut self, msg: InputMsg) {
        match &msg {
            InputMsg::Monitor { index } => {
                if let Ok(m) = platform::monitors() {
                    self.monitors = m;
                }
                self.index = *index;
                return;
            }
            InputMsg::Down { button, .. } => {
                self.held_buttons.insert(button.unwrap_or(Btn::Left));
            }
            InputMsg::Up { button, .. } => {
                self.held_buttons.remove(&button.unwrap_or(Btn::Left));
            }
            InputMsg::Key { key, action, .. } => match action.as_deref() {
                Some("down") => {
                    self.held_keys.insert(key.clone());
                }
                Some("up") => {
                    self.held_keys.remove(key);
                }
                _ => {}
            },
            _ => {}
        }
        let Some(m) = self.monitor() else { return };
        for c in input::to_cmds(&msg, m) {
            let _ = input::post(c);
        }
    }

    /// Never leave a button or key stuck down when the phone disconnects.
    fn release_all(&mut self) {
        for b in self.held_buttons.drain() {
            let _ = input::post(Cmd::Button(b, Dir::Up));
        }
        for k in self.held_keys.drain() {
            let _ = input::post(Cmd::Key { key: k, mods: vec![], dir: Dir::Up });
        }
    }
}

async fn ws_input(
    State(ctx): State<Ctx>,
    ws: WebSocketUpgrade,
    headers: HeaderMap,
    RawQuery(raw): RawQuery,
    Query(q): Query<InputQuery>,
) -> ApiResult<Response> {
    ensure_supported()?;
    let who = caller_name(&ctx, &headers, raw.as_deref(), q.client.as_deref());
    let monitors = blocking(platform::monitors).await?;
    let index = q.monitor.unwrap_or(0);
    Ok(ws.on_upgrade(move |socket| async move {
        let first = !crate::util::has_viewers("screen", "control");
        let guard = ViewerGuard::new(&ctx, "screen", "control", &who);
        if first {
            ctx.notify_desktop("Remote control active", &format!("Mouse and keyboard controlled from {who}"));
        }
        ctx.timeline().warn("screen", format!("Remote control started from {who}"));
        let started = Instant::now();
        let session = Arc::new(Mutex::new(InputSession { monitors, index, held_buttons: HashSet::new(), held_keys: HashSet::new() }));
        let s2 = session.clone();
        // No outgoing stream besides pongs/errors; keep `out` pending forever.
        let out = Box::pin(futures::stream::pending::<Msg>());
        pump(socket, out, move |m| {
            if let Incoming::Text(t) = m {
                match serde_json::from_str::<InputMsg>(&t) {
                    Ok(msg) => s2.lock().handle(msg),
                    Err(e) => tracing::debug!("bad input message: {e}"),
                }
            }
            true
        })
        .await;
        session.lock().release_all();
        drop(guard);
        ctx.timeline().info("screen", format!("Remote control ended ({who}, {})", fmt_duration(started.elapsed())));
    }))
}

#[derive(Deserialize)]
struct TextBody {
    text: String,
}

async fn post_text(Json(b): Json<TextBody>) -> ApiResult<Json<Value>> {
    if b.text.chars().count() > 10_000 {
        return Err(ApiError::bad("text too long (max 10000 chars)"));
    }
    input::exec(Cmd::Text(b.text)).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct KeyBody {
    key: String,
    #[serde(default)]
    modifiers: Vec<String>,
}

async fn post_key(Json(b): Json<KeyBody>) -> ApiResult<Json<Value>> {
    input::exec(Cmd::Key { key: b.key, mods: b.modifiers, dir: Dir::Click }).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct InputBody {
    #[serde(default)]
    monitor: usize,
    #[serde(flatten)]
    msg: Value,
}

/// One-shot remote-input message (same schema as the `/stream/input` WS).
async fn post_input(Json(b): Json<InputBody>) -> ApiResult<Json<Value>> {
    let msg: InputMsg = serde_json::from_value(b.msg).map_err(|e| ApiError::bad(format!("input: {e}")))?;
    let m = monitor_or_default(b.monitor).await;
    for c in input::to_cmds(&msg, &m) {
        input::exec(c).await?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// Monitor `index` (else the first; else a 1×1 dummy so normalized maths stays sane).
async fn monitor_or_default(index: usize) -> Monitor {
    let mons = blocking(platform::monitors).await.unwrap_or_default();
    mons.get(index).or_else(|| mons.first()).cloned().unwrap_or(Monitor {
        index: 0,
        name: String::new(),
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        primary: true,
    })
}

/// A UI element's rect → `{x,y,w,h}` normalized to `m` (clipped to it), but only when it
/// plausibly is the click target: non-empty, contains the clicked pixel and covers at most a
/// quarter of the monitor (a whole window / pane isn't a useful outline).
fn norm_bounds(m: &Monitor, px: i32, py: i32, e: &UiElement) -> Option<Value> {
    let (mw, mh) = (m.width as i64, m.height as i64);
    if e.width <= 0 || e.height <= 0 || mw <= 0 || mh <= 0 {
        return None;
    }
    let (ex0, ey0) = (e.x as i64, e.y as i64);
    let (ex1, ey1) = (ex0 + e.width as i64, ey0 + e.height as i64);
    let (px, py) = (px as i64, py as i64);
    if px < ex0 || px >= ex1 || py < ey0 || py >= ey1 {
        return None;
    }
    let (mx, my) = (m.x as i64, m.y as i64);
    let (x0, y0, x1, y1) = (ex0.max(mx), ey0.max(my), ex1.min(mx + mw), ey1.min(my + mh));
    if x1 <= x0 || y1 <= y0 || (x1 - x0) * (y1 - y0) * 4 > mw * mh {
        return None;
    }
    let r = |v: f64| (v * 10_000.0).round() / 10_000.0;
    Some(json!({
        "x": r((x0 - mx) as f64 / mw as f64),
        "y": r((y0 - my) as f64 / mh as f64),
        "w": r((x1 - x0) as f64 / mw as f64),
        "h": r((y1 - y0) as f64 / mh as f64),
    }))
}

/// `{x, y}` (0..1) + `monitor` from action args.
fn point_args(a: &Value) -> ApiResult<(f64, f64, usize)> {
    let unit = |k: &str| a.get(k).and_then(Value::as_f64).filter(|v| (0.0..=1.0).contains(v)).ok_or_else(|| ApiError::bad(format!("{k} must be a number 0..1")));
    Ok((unit("x")?, unit("y")?, a.get("monitor").and_then(Value::as_u64).unwrap_or(0) as usize))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("screen", cfg!(any(windows, target_os = "macos")));
    ctx.set_cap("screen_stream", cfg!(any(windows, target_os = "macos")));
    ctx.set_cap("input", input::supported());
    ctx.actions().register(
        spec("screen.screenshot", "Take a screenshot of the computer").args(json!({ "monitor": "index (default 0)", "max_width": "px (default 1280)" })),
        |c, a: Value| async move {
            ensure_supported()?;
            let m = a.get("monitor").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
            let w = a.get("max_width").and_then(|x| x.as_u64()).unwrap_or(1280) as u32;
            let (jpg, width, height) = blocking(move || shot(m, 1.0, w, 70)).await?;
            c.timeline().info("screen", "Screenshot taken (action)");
            let b64 = base64::engine::general_purpose::STANDARD.encode(&jpg);
            Ok(json!({ "image": format!("data:image/jpeg;base64,{b64}"), "width": width, "height": height, "monitor": m }))
        },
    );
    ctx.actions().register(spec("input.text", "Type text on the computer").args(json!({ "text": "string" })), |_c, a: Value| async move {
        let t = a.get("text").and_then(|x| x.as_str()).ok_or_else(|| ApiError::bad("text required"))?.to_string();
        input::exec(Cmd::Text(t.chars().take(10_000).collect())).await?;
        Ok(json!({ "ok": true }))
    });
    ctx.actions().register(
        spec("input.key", "Press a key / shortcut on the computer").args(json!({ "key": "e.g. enter, tab, f5, a", "modifiers": "[ctrl, shift, alt, win]" })),
        |_c, a: Value| async move {
            let key = a.get("key").and_then(|x| x.as_str()).ok_or_else(|| ApiError::bad("key required"))?.to_string();
            let mods = a
                .get("modifiers")
                .and_then(|x| x.as_array())
                .map(|v| v.iter().filter_map(|m| m.as_str().map(String::from)).collect())
                .unwrap_or_default();
            input::exec(Cmd::Key { key, mods, dir: Dir::Click }).await?;
            Ok(json!({ "ok": true }))
        },
    );
    // Dangerous: a click can confirm anything, so AI proposals of it always need a tap.
    ctx.actions().register(
        spec("input.click", "Click on the screen")
            .args(json!({
                "x": "float 0..1 of the monitor width",
                "y": "float 0..1 of the monitor height",
                "monitor": "index (default 0 = the one in screenshots)",
                "button": "left|right|middle (default left)",
                "double": "bool?",
                "bounds": "{x,y,w,h} 0..1: rect of the control being clicked (optional, shown to the user)",
            }))
            .danger(),
        |c, a: Value| async move {
            let (x, y, monitor) = point_args(&a)?;
            let button: Option<Btn> = match a.get("button") {
                None | Some(Value::Null) => None,
                Some(b) => Some(serde_json::from_value(b.clone()).map_err(|_| ApiError::bad("button must be left, right or middle"))?),
            };
            let double = a.get("double").and_then(Value::as_bool).unwrap_or(false);
            let m = monitor_or_default(monitor).await;
            for cmd in input::to_cmds(&InputMsg::Click { button, x: Some(x), y: Some(y), double }, &m) {
                input::exec(cmd).await?;
            }
            c.timeline().info("screen", format!("Clicked at {:.0}%, {:.0}% of monitor {} (action)", x * 100.0, y * 100.0, m.index));
            Ok(json!({ "ok": true }))
        },
    );
    ctx.actions().register(
        spec("input.element_at", "Find the UI control under a screen point").args(json!({ "x": "float 0..1", "y": "float 0..1", "monitor": "index (default 0)" })),
        |_c, a: Value| async move {
            let (x, y, monitor) = point_args(&a)?;
            let m = monitor_or_default(monitor).await;
            let (px, py) = input::abs_point(&m, x, y);
            let el = blocking(move || platform::element_at(px, py)).await?;
            let bounds = el.as_ref().and_then(|e| norm_bounds(&m, px, py, e));
            Ok(json!({
                "bounds": bounds,
                "name": el.as_ref().map(|e| e.name.clone()),
                "control": el.as_ref().map(|e| e.control.clone()),
            }))
        },
    );
}

pub fn routes() -> ModRouter {
    Router::new()
        .route("/screen/monitors", get(get_monitors))
        .route("/screen/shot", get(get_shot))
        .route("/stream/screen", get(ws_screen))
        .route("/stream/input", get(ws_input))
        .route("/input", post(post_input))
        .route("/input/text", post(post_text))
        .route("/input/key", post(post_key))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mon(x: i32, y: i32, w: u32, h: u32) -> Monitor {
        Monitor { index: 0, name: String::new(), x, y, width: w, height: h, primary: true }
    }

    fn el(x: i32, y: i32, w: i32, h: i32) -> UiElement {
        UiElement { x, y, width: w, height: h, name: "Update".into(), control: "button".into() }
    }

    #[test]
    fn bounds_normalized_to_monitor() {
        // Second monitor to the right of a 1920-wide primary.
        let m = mon(1920, 0, 2000, 1000);
        let b = norm_bounds(&m, 2150, 120, &el(2120, 100, 200, 50)).unwrap();
        assert_eq!(b, json!({ "x": 0.1, "y": 0.1, "w": 0.1, "h": 0.05 }));
    }

    #[test]
    fn bounds_rejected_when_implausible() {
        let m = mon(0, 0, 2000, 1000);
        // point outside the element
        assert!(norm_bounds(&m, 10, 10, &el(100, 100, 50, 20)).is_none());
        // a whole window
        assert!(norm_bounds(&m, 500, 500, &el(0, 0, 1600, 900)).is_none());
        // empty
        assert!(norm_bounds(&m, 100, 100, &el(100, 100, 0, 20)).is_none());
        // clipped to the monitor edge
        let b = norm_bounds(&m, 5, 5, &el(-50, 0, 100, 100)).unwrap();
        assert_eq!(b, json!({ "x": 0.0, "y": 0.0, "w": 0.025, "h": 0.1 }));
    }

    #[test]
    fn click_point_args() {
        assert_eq!(point_args(&json!({ "x": 0.5, "y": 0.25 })).unwrap(), (0.5, 0.25, 0));
        assert_eq!(point_args(&json!({ "x": 0, "y": 1, "monitor": 1 })).unwrap(), (0.0, 1.0, 1));
        assert!(point_args(&json!({ "x": 1.5, "y": 0.2 })).is_err());
        assert!(point_args(&json!({ "x": 640, "y": 480 })).is_err());
        assert!(point_args(&json!({ "y": 0.2 })).is_err());
    }
}
