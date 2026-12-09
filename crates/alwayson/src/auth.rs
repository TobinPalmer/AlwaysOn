//! Device pairing + token auth.
//!
//! Flow A (at the PC):   `alwayson pair` → prints 6-digit code + QR → phone opens
//!                        `/#/pair?code=123456` → POST /api/v1/pair/confirm.
//! Flow B (from phone):  POST /api/v1/pair/request {device} → PC shows a toast with a code →
//!                        user types it → POST /api/v1/pair/confirm.
//!
//! On success the device receives a 256-bit token (cookie `ao_token`, HttpOnly, 1 year) and the
//! JSON body (for clients that prefer Bearer auth). Only SHA-256 hashes are stored on disk.

use ao_core::paths::Paths;
use ao_core::{ApiError, ApiResult, Ctx};
use axum::extract::{Path as AxPath, Request, State};
use axum::http::{header, HeaderMap, HeaderValue};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::OnceLock;

pub const COOKIE: &str = "ao_token";
const CODE_TTL_MS: i64 = 10 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub token_hash: String,
    pub created: i64,
    pub last_seen: i64,
    #[serde(default)]
    pub user_agent: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct Store {
    devices: Vec<Device>,
    /// One-time codes created by the CLI (`alwayson pair`): code -> expiry ms.
    #[serde(default)]
    cli_codes: HashMap<String, i64>,
}

fn hash(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

fn load(paths: &Paths) -> Store {
    std::fs::read_to_string(paths.devices_file()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn save(paths: &Paths, s: &Store) {
    let tmp = paths.devices_file().with_extension("json.tmp");
    if let Ok(text) = serde_json::to_string_pretty(s) {
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, paths.devices_file());
        }
    }
}

static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
fn lock() -> parking_lot::MutexGuard<'static, ()> {
    LOCK.get_or_init(|| Mutex::new(())).lock()
}

fn six_digits() -> String {
    format!("{:06}", rand::thread_rng().gen_range(0..1_000_000))
}

// ---------- pending phone-initiated requests ----------

struct Pending {
    code: String,
    expires: i64,
    attempts: u32,
}

static PENDING: OnceLock<Mutex<HashMap<String, Pending>>> = OnceLock::new();
fn pending() -> parking_lot::MutexGuard<'static, HashMap<String, Pending>> {
    PENDING.get_or_init(Default::default).lock()
}

/// Global brute-force guard: failed confirms in the last 10 minutes.
static FAILS: OnceLock<Mutex<Vec<i64>>> = OnceLock::new();
fn too_many_failures() -> bool {
    let now = ao_core::now_ms();
    let mut f = FAILS.get_or_init(Default::default).lock();
    f.retain(|t| now - t < CODE_TTL_MS);
    f.len() >= 10
}
fn record_failure() {
    FAILS.get_or_init(Default::default).lock().push(ao_core::now_ms());
}

#[derive(Deserialize)]
struct RequestBody {
    device: String,
}

async fn pair_request(State(ctx): State<Ctx>, Json(b): Json<RequestBody>) -> ApiResult<Json<serde_json::Value>> {
    if too_many_failures() {
        return Err(ApiError::Conflict("Too many attempts. Try again in a few minutes.".into()));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let code = six_digits();
    let device = b.device.chars().take(48).collect::<String>();
    pending().insert(id.clone(), Pending { code: code.clone(), expires: ao_core::now_ms() + CODE_TTL_MS, attempts: 0 });
    ctx.notify_desktop("AlwaysOn pairing", &format!("{device} wants to connect. Code: {code}"));
    ctx.timeline().info("auth", format!("Pairing requested by {device}"));
    tracing::info!("pairing code for {device}: {code}");
    Ok(Json(json!({ "request_id": id, "expires_in": CODE_TTL_MS / 1000 })))
}

#[derive(Deserialize)]
struct ConfirmBody {
    code: String,
    device: String,
    #[serde(default)]
    request_id: Option<String>,
}

async fn pair_confirm(State(ctx): State<Ctx>, headers: HeaderMap, Json(b): Json<ConfirmBody>) -> ApiResult<Response> {
    if too_many_failures() {
        return Err(ApiError::Conflict("Too many attempts. Try again in a few minutes.".into()));
    }
    let now = ao_core::now_ms();
    let code = b.code.trim().to_string();
    let mut ok = false;
    if let Some(rid) = &b.request_id {
        let mut p = pending();
        if let Some(entry) = p.get_mut(rid) {
            entry.attempts += 1;
            if entry.expires > now && entry.attempts <= 5 && entry.code == code {
                ok = true;
            }
            if ok || entry.attempts > 5 || entry.expires <= now {
                p.remove(rid);
            }
        }
    }
    let _g = lock();
    let mut store = load(ctx.paths());
    store.cli_codes.retain(|_, exp| *exp > now);
    if !ok && store.cli_codes.remove(&code).is_some() {
        ok = true;
    }
    if !ok {
        save(ctx.paths(), &store);
        record_failure();
        return Err(ApiError::BadRequest("That code didn't match. Check the code on your computer.".into()));
    }
    let token = hex::encode(rand::thread_rng().gen::<[u8; 32]>());
    let ua = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let device = Device {
        id: uuid::Uuid::new_v4().to_string(),
        name: b.device.chars().take(48).collect(),
        token_hash: hash(&token),
        created: now,
        last_seen: now,
        user_agent: ua,
    };
    store.devices.push(device.clone());
    save(ctx.paths(), &store);
    drop(_g);
    ctx.timeline().success("auth", format!("{} paired", device.name));
    ctx.notify_desktop("AlwaysOn", &format!("{} is now paired", device.name));

    let secure = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(|p| p == "https")
        .unwrap_or(false);
    let cookie = format!(
        "{COOKIE}={token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict{}",
        if secure { "; Secure" } else { "" }
    );
    let mut resp = Json(json!({ "token": token, "device": { "id": device.id, "name": device.name } })).into_response();
    resp.headers_mut().insert(header::SET_COOKIE, HeaderValue::from_str(&cookie).unwrap());
    Ok(resp)
}

/// Extract the presented token from cookie / bearer / `?token=`.
fn presented_token(req: &Request) -> Option<String> {
    if let Some(v) = req.headers().get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(t) = v.strip_prefix("Bearer ") {
            return Some(t.trim().to_string());
        }
    }
    if let Some(c) = req.headers().get(header::COOKIE).and_then(|v| v.to_str().ok()) {
        for part in c.split(';') {
            if let Some(t) = part.trim().strip_prefix(&format!("{COOKIE}=")) {
                return Some(t.to_string());
            }
        }
    }
    req.uri().query().and_then(|q| {
        q.split('&').find_map(|kv| kv.strip_prefix("token=").map(|t| t.to_string()))
    })
}

/// Device id of the authenticated caller (inserted as a request extension).
#[derive(Clone, Debug)]
pub struct AuthedDevice {
    pub id: String,
    pub name: String,
}

static LAST_SEEN_FLUSH: OnceLock<Mutex<i64>> = OnceLock::new();

pub async fn require_auth(State(ctx): State<Ctx>, mut req: Request, next: Next) -> Result<Response, ApiError> {
    let token = presented_token(&req).ok_or(ApiError::Unauthorized)?;
    let h = hash(&token);
    let store = load(ctx.paths());
    let dev = store.devices.iter().find(|d| d.token_hash == h).cloned().ok_or(ApiError::Unauthorized)?;
    // Touch last_seen at most once a minute.
    {
        let now = ao_core::now_ms();
        let mut last = LAST_SEEN_FLUSH.get_or_init(Default::default).lock();
        if now - *last > 60_000 {
            *last = now;
            let _g = lock();
            let mut s = load(ctx.paths());
            if let Some(d) = s.devices.iter_mut().find(|d| d.token_hash == h) {
                d.last_seen = now;
            }
            save(ctx.paths(), &s);
        }
    }
    req.extensions_mut().insert(AuthedDevice { id: dev.id, name: dev.name });
    Ok(next.run(req).await)
}

async fn me(axum::Extension(d): axum::Extension<AuthedDevice>) -> Json<serde_json::Value> {
    Json(json!({ "id": d.id, "name": d.name }))
}

async fn list_devices(State(ctx): State<Ctx>, axum::Extension(me): axum::Extension<AuthedDevice>) -> Json<serde_json::Value> {
    let s = load(ctx.paths());
    let list: Vec<_> = s
        .devices
        .iter()
        .map(|d| json!({ "id": d.id, "name": d.name, "created": d.created, "last_seen": d.last_seen, "user_agent": d.user_agent, "current": d.id == me.id }))
        .collect();
    Json(json!({ "devices": list }))
}

async fn revoke_device(State(ctx): State<Ctx>, AxPath(id): AxPath<String>) -> ApiResult<Json<serde_json::Value>> {
    let _g = lock();
    let mut s = load(ctx.paths());
    let before = s.devices.len();
    let name = s.devices.iter().find(|d| d.id == id).map(|d| d.name.clone());
    s.devices.retain(|d| d.id != id);
    if s.devices.len() == before {
        return Err(ApiError::NotFound("device".into()));
    }
    save(ctx.paths(), &s);
    ctx.timeline().warn("auth", format!("{} was unpaired", name.unwrap_or_default()));
    Ok(Json(json!({ "ok": true })))
}

async fn logout(State(ctx): State<Ctx>, axum::Extension(me): axum::Extension<AuthedDevice>) -> Response {
    let _ = revoke_device(State(ctx), AxPath(me.id)).await;
    let mut r = Json(json!({ "ok": true })).into_response();
    r.headers_mut().insert(header::SET_COOKIE, HeaderValue::from_static("ao_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict"));
    r
}

/// Unauthenticated routes.
pub fn public_routes() -> Router<Ctx> {
    Router::new().route("/pair/request", post(pair_request)).route("/pair/confirm", post(pair_confirm))
}

/// Authenticated routes.
pub fn routes() -> Router<Ctx> {
    Router::new()
        .route("/auth/me", get(me))
        .route("/auth/logout", post(logout))
        .route("/devices", get(list_devices))
        .route("/devices/{id}", delete(revoke_device))
}

// ---------- CLI ----------

pub fn cli_pair(paths: &Paths) -> anyhow::Result<()> {
    let code = six_digits();
    {
        let _g = lock();
        let mut s = load(paths);
        let now = ao_core::now_ms();
        s.cli_codes.retain(|_, e| *e > now);
        s.cli_codes.insert(code.clone(), now + CODE_TTL_MS);
        save(paths, &s);
    }
    let cfg = ao_core::config::Config::load(&paths.config_file());
    let ip = local_ip_address::local_ip().map(|i| i.to_string()).unwrap_or_else(|_| "localhost".into());
    let url = format!("http://{ip}:{}/#/pair?code={code}", cfg.port);
    println!();
    println!("  AlwaysOn pairing code:  {}  {}", &code[..3], &code[3..]);
    println!("  (valid for 10 minutes, single use)");
    println!();
    if let Ok(qr) = qrcode::QrCode::new(url.as_bytes()) {
        let s = qr.render::<qrcode::render::unicode::Dense1x2>().quiet_zone(true).build();
        println!("{s}");
    }
    println!("  Scan, or open {url}");
    println!("  Using Tailscale? Open https://<this-machine>.<tailnet>.ts.net/#/pair?code={code}");
    println!();
    Ok(())
}

pub fn cli_devices(paths: &Paths) -> anyhow::Result<()> {
    let s = load(paths);
    if s.devices.is_empty() {
        println!("No paired devices. Run `alwayson pair`.");
    }
    for d in s.devices {
        let seen = chrono::DateTime::from_timestamp_millis(d.last_seen).map(|t| t.to_rfc3339()).unwrap_or_default();
        println!("{}  {:<24}  last seen {}", &d.id[..8], d.name, seen);
    }
    Ok(())
}
