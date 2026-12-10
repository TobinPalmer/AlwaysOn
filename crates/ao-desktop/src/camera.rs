//! Camera streaming with strict privacy rules:
//! * the device is opened (LED + Windows privacy indicator on) only while ≥1 viewer is connected,
//!   and released within one frame after the last viewer leaves / times out (25 s without ping);
//! * every new viewer triggers a desktop toast + timeline warning; topic `camera` lists viewers.

use crate::platform::{self, CameraFormat};
use crate::stream::{broadcast_stream, pump, CaptureCtx, Msg, Shared};
use crate::util::{blocking, caller_name, fmt_duration, ViewerGuard};
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{Query, RawQuery, State};
use axum::http::{header, HeaderMap};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

static CAM: Shared = Shared::new(2);

#[derive(Deserialize, Default, Clone)]
struct CamQuery {
    /// Camera index, id or name substring (default: first non-IR camera).
    device: Option<String>,
    w: Option<u32>,
    h: Option<u32>,
    fps: Option<u32>,
    /// Viewer label fallback when the token can't be resolved to a device name.
    client: Option<String>,
}

#[derive(Clone)]
struct Req {
    device: Option<String>,
    w: u32,
    h: u32,
    fps: u32,
}

impl From<&CamQuery> for Req {
    fn from(q: &CamQuery) -> Self {
        Req {
            device: q.device.clone().filter(|d| !d.is_empty()),
            w: q.w.unwrap_or(1280).clamp(160, 3840),
            h: q.h.unwrap_or(720).clamp(120, 2160),
            fps: q.fps.unwrap_or(15).clamp(1, 60),
        }
    }
}

fn format_json(f: &CameraFormat) -> Value {
    json!({ "type": "info", "width": f.width, "height": f.height, "fps": f.fps, "mode": f.mode, "device": f.device })
}

/// Runs on the capture thread for as long as anyone is watching.
fn capture(ctx: Ctx, req: Req, who: String, c: CaptureCtx) {
    let mut src = match platform::camera_open(req.device.as_deref(), req.w, req.h, req.fps) {
        Ok(s) => s,
        Err(e) => {
            ctx.timeline().error("camera", format!("Camera failed to open: {e}"));
            let _ = c.tx.send(Msg::Error(e.to_string()));
            return;
        }
    };
    let fmt = src.format();
    let started = Instant::now();
    ctx.timeline().warn("camera", format!("Camera turned on ({}, {}x{} {}) for {who}", fmt.device, fmt.width, fmt.height, fmt.mode));
    c.set_info(format_json(&fmt));
    let min_gap = Duration::from_secs_f64(1.0 / req.fps.max(1) as f64 * 0.9);
    let mut last = Instant::now() - Duration::from_secs(1);
    let mut errors = 0u32;
    while !c.stopped() {
        match src.read() {
            Ok(jpg) => {
                errors = 0;
                if last.elapsed() >= min_gap {
                    last = Instant::now();
                    let _ = c.tx.send(Msg::Frame(jpg.into()));
                }
            }
            Err(e) => {
                errors += 1;
                if errors >= 20 {
                    ctx.timeline().error("camera", format!("Camera stopped: {e}"));
                    let _ = c.tx.send(Msg::Error(e.to_string()));
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
    drop(src); // releases the device → LED off
    ctx.timeline().info("camera", format!("Camera turned off (on for {})", fmt_duration(started.elapsed())));
}

fn announce(ctx: &Ctx, who: &str, what: &str) {
    ctx.notify_desktop("Camera in use", &format!("{what} remotely from {who}"));
}

async fn ws_camera(
    State(ctx): State<Ctx>,
    ws: WebSocketUpgrade,
    headers: HeaderMap,
    RawQuery(raw): RawQuery,
    Query(q): Query<CamQuery>,
) -> ApiResult<Response> {
    if !cfg!(any(windows, target_os = "macos")) {
        return Err(ApiError::unsupported("camera"));
    }
    let who = caller_name(&ctx, &headers, raw.as_deref(), q.client.as_deref());
    let req = Req::from(&q);
    Ok(ws.on_upgrade(move |socket| async move {
        // Viewer registered first so the topic shows the viewer the moment the LED turns on.
        let viewer = ViewerGuard::new(&ctx, "camera", "view", &who);
        announce(&ctx, &who, "Viewed");
        let (c2, w2) = (ctx.clone(), who.clone());
        let (joined, guard) = CAM.join("camera", move |cc| capture(c2, req, w2, cc));
        let pre = joined.info.map(Msg::Info);
        let out = futures::stream::iter(pre).chain(broadcast_stream(joined.rx));
        pump(socket, Box::pin(out), |_| true).await;
        guard.release();
        drop(viewer);
    }))
}

async fn get_devices() -> ApiResult<Json<Value>> {
    Ok(Json(json!({ "devices": blocking(platform::camera_devices).await? })))
}

/// Open the camera, let auto-exposure settle, grab one frame, close. Still toasts.
async fn snapshot(ctx: &Ctx, req: Req, who: &str) -> ApiResult<Vec<u8>> {
    if !cfg!(any(windows, target_os = "macos")) {
        return Err(ApiError::unsupported("camera"));
    }
    let viewer = ViewerGuard::new(ctx, "camera", "view", who);
    announce(ctx, who, "Snapshot taken");
    let (c2, w2) = (ctx.clone(), who.to_string());
    let (joined, guard) = CAM.join("camera", move |cc| capture(c2, req, w2, cc));
    let warm = joined.first;
    let mut rx = broadcast_stream(joined.rx);
    let fut = async {
        let mut first_at: Option<Instant> = None;
        let mut n = 0;
        while let Some(m) = rx.next().await {
            match m {
                Msg::Frame(b) => {
                    n += 1;
                    let t = *first_at.get_or_insert_with(Instant::now);
                    // Fresh device: skip ~0.7 s of frames while exposure / white balance settle.
                    if !warm || n >= 12 || t.elapsed() >= Duration::from_millis(700) {
                        return Ok(b.to_vec());
                    }
                }
                Msg::Error(e) => return Err(ApiError::internal(e)),
                Msg::Info(_) => {}
            }
        }
        Err(ApiError::internal("camera closed"))
    };
    let r = tokio::time::timeout(Duration::from_secs(10), fut).await.unwrap_or_else(|_| Err(ApiError::internal("camera timeout")));
    guard.release();
    drop(viewer);
    ctx.timeline().warn("camera", format!("Camera snapshot taken from {who}"));
    r
}

async fn get_snapshot(State(ctx): State<Ctx>, headers: HeaderMap, RawQuery(raw): RawQuery, Query(q): Query<CamQuery>) -> ApiResult<Response> {
    let who = caller_name(&ctx, &headers, raw.as_deref(), q.client.as_deref());
    let jpg = snapshot(&ctx, Req::from(&q), &who).await?;
    Ok(([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "no-store")], jpg).into_response())
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("camera", false);
    // Same privacy path as GET /camera/snapshot: toast, timeline, LED on while capturing.
    ctx.actions().register(
        ao_core::actions::spec("camera.snapshot", "Take a photo with the computer's camera (shows camera light + toast)")
            .args(json!({ "device": "optional camera index/name" })),
        |c, a: Value| async move {
            let q = CamQuery { device: a.get("device").and_then(|x| x.as_str()).map(String::from), w: Some(1280), h: Some(720), ..Default::default() };
            let jpg = snapshot(&c, Req::from(&q), "AlwaysOn AI").await?;
            use base64::Engine;
            let b64 = base64::engine::general_purpose::STANDARD.encode(&jpg);
            Ok(json!({ "image": format!("data:image/jpeg;base64,{b64}") }))
        },
    );
    if cfg!(any(windows, target_os = "macos")) {
        let c = ctx.clone();
        tokio::spawn(async move {
            let n = blocking(platform::camera_devices).await.map(|d| d.len()).unwrap_or(0);
            c.set_cap("camera", n > 0);
        });
    }
}

/// `POST /camera/watch/{id}/test` (replay a watch rule over recent footage): the agent never
/// records the camera — it only opens it for a snapshot or while a phone is streaming — and keeps
/// no detection events, so there is nothing to test a rule against.
async fn watch_test() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported("testing a watch rule needs recorded camera footage or events, and the agent doesn't record the camera (it's only on for snapshots and live streams)"))
}

pub fn routes() -> ModRouter {
    Router::new()
        .route("/camera/devices", get(get_devices))
        .route("/camera/watch/{id}/test", post(watch_test))
        .route("/camera/snapshot", get(get_snapshot))
        .route("/stream/camera", get(ws_camera))
}
