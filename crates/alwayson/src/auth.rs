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
    /// Address the device last connected from (TCP peer; `X-Forwarded-For` only when the peer is
    /// loopback, i.e. a local reverse proxy such as `tailscale serve`).
    #[serde(default)]
    pub last_ip: Option<String>,
}

impl Device {
    fn to_json(&self, me: Option<&str>) -> serde_json::Value {
        json!({
            "id": self.id,
            "name": self.name,
            "created": self.created,
            "last_seen": self.last_seen,
            "user_agent": self.user_agent,
            "current": me == Some(self.id.as_str()),
            "last_ip": self.last_ip,
            "last_network": self.last_ip.as_deref().map(classify_network),
            // No GeoIP database on the PC; never guessed.
            "last_location": null,
        })
    }
}

/// `lan` | `tailscale` | `remote` (same rules as the PWA's `classify`). Loopback counts as `lan`.
pub fn classify_network(ip: &str) -> &'static str {
    let ip = ip.trim().trim_start_matches("::ffff:");
    match ip.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(v4)) => {
            let o = v4.octets();
            if o[0] == 100 && (64..=127).contains(&o[1]) {
                "tailscale"
            } else if v4.is_private() || v4.is_loopback() || v4.is_link_local() {
                "lan"
            } else {
                "remote"
            }
        }
        Ok(std::net::IpAddr::V6(v6)) => {
            let s = v6.segments();
            if s[0] == 0xfd7a && s[1] == 0x115c && s[2] == 0xa1e0 {
                "tailscale"
            } else if v6.is_loopback() || (s[0] & 0xfe00) == 0xfc00 || (s[0] & 0xffc0) == 0xfe80 {
                "lan"
            } else {
                "remote"
            }
        }
        Err(_) => "remote",
    }
}

/// Client address: the TCP peer, or the first `X-Forwarded-For` hop when the peer is loopback.
pub fn client_ip(peer: Option<std::net::SocketAddr>, headers: &HeaderMap) -> Option<String> {
    let peer = peer?.ip();
    let peer = match peer {
        std::net::IpAddr::V6(v6) => v6.to_ipv4_mapped().map(std::net::IpAddr::V4).unwrap_or(peer),
        p => p,
    };
    if peer.is_loopback() {
        if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
            if let Some(first) = xff.split(',').map(str::trim).find(|s| s.parse::<std::net::IpAddr>().is_ok()) {
                return Some(first.to_string());
            }
        }
    }
    Some(peer.to_string())
}

/// Primary LAN address (for pairing URLs / `GET /health`).
pub fn lan_ip() -> Option<String> {
    local_ip_address::local_ip().ok().map(|i| i.to_string())
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SecurityConfig {
    /// Unpair devices that haven't connected for this many days (unset = never).
    pub stale_days: Option<u32>,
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
        last_ip: None,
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

/// Per device: when last_seen was last written.
static LAST_SEEN_FLUSH: OnceLock<Mutex<HashMap<String, i64>>> = OnceLock::new();

pub async fn require_auth(State(ctx): State<Ctx>, mut req: Request, next: Next) -> Result<Response, ApiError> {
    let token = presented_token(&req).ok_or(ApiError::Unauthorized)?;
    let h = hash(&token);
    let store = load(ctx.paths());
    let dev = store.devices.iter().find(|d| d.token_hash == h).cloned().ok_or(ApiError::Unauthorized)?;
    let peer = req.extensions().get::<axum::extract::ConnectInfo<std::net::SocketAddr>>().map(|c| c.0);
    let ip = client_ip(peer, req.headers());
    // Touch last_seen at most once a minute per device, and immediately when the address changes.
    {
        let now = ao_core::now_ms();
        let mut last = LAST_SEEN_FLUSH.get_or_init(Default::default).lock();
        let prev = last.get(&dev.id).copied().unwrap_or(0);
        let ip_changed = ip.is_some() && ip != dev.last_ip;
        if now - prev > 60_000 || ip_changed {
            last.insert(dev.id.clone(), now);
            drop(last);
            let _g = lock();
            let mut s = load(ctx.paths());
            if let Some(d) = s.devices.iter_mut().find(|d| d.token_hash == h) {
                d.last_seen = now;
                if ip.is_some() {
                    d.last_ip = ip.clone();
                }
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
    let list: Vec<_> = s.devices.iter().map(|d| d.to_json(Some(&me.id))).collect();
    let sec: SecurityConfig = ctx.module_config("security");
    // Tokens don't expire or rotate (revoke by unpairing), so rotation_days is honestly null.
    Json(json!({ "devices": list, "security": { "rotation_days": null, "stale_days": sec.stale_days } }))
}

#[derive(Deserialize)]
struct RenameBody {
    name: String,
}

/// Pure validation for device names: trimmed, 1-40 chars, no control characters.
pub fn valid_device_name(raw: &str) -> Result<String, &'static str> {
    let name = raw.trim();
    if name.is_empty() {
        return Err("Name can’t be empty");
    }
    if name.chars().count() > 40 {
        return Err("Use 40 characters or fewer");
    }
    if name.chars().any(char::is_control) {
        return Err("Name can’t contain control characters");
    }
    Ok(name.to_string())
}

async fn rename_device(
    State(ctx): State<Ctx>,
    axum::Extension(me): axum::Extension<AuthedDevice>,
    AxPath(id): AxPath<String>,
    Json(b): Json<RenameBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let name = valid_device_name(&b.name).map_err(ApiError::bad)?;
    let _g = lock();
    let mut s = load(ctx.paths());
    let d = s.devices.iter_mut().find(|d| d.id == id).ok_or_else(|| ApiError::NotFound("Device not found".into()))?;
    let old = std::mem::replace(&mut d.name, name.clone());
    let out = d.to_json(Some(&me.id));
    save(ctx.paths(), &s);
    if old != name {
        ctx.timeline().info("auth", format!("{old} renamed to {name}"));
    }
    Ok(Json(out))
}

fn remove_device(ctx: &Ctx, id: &str) -> Option<String> {
    let _g = lock();
    let mut s = load(ctx.paths());
    let name = s.devices.iter().find(|d| d.id == id).map(|d| d.name.clone())?;
    s.devices.retain(|d| d.id != id);
    save(ctx.paths(), &s);
    drop(_g);
    crate::timeline_ext::forget_device(ctx, id);
    crate::push::forget_device(ctx, id);
    Some(name)
}

async fn revoke_device(State(ctx): State<Ctx>, AxPath(id): AxPath<String>) -> ApiResult<Json<serde_json::Value>> {
    let name = remove_device(&ctx, &id).ok_or_else(|| ApiError::NotFound("device".into()))?;
    ctx.timeline().warn("auth", format!("{name} was unpaired"));
    Ok(Json(json!({ "ok": true })))
}

/// Devices not seen for longer than `days` (pure).
pub fn stale_ids(devices: &[Device], days: u32, now: i64) -> Vec<String> {
    let limit = i64::from(days) * 86_400_000;
    devices.iter().filter(|d| now - d.last_seen.max(d.created) > limit).map(|d| d.id.clone()).collect()
}

/// Unpair devices idle for more than `[security] stale_days` (no-op when unset). Runs hourly.
pub async fn stale_loop(ctx: Ctx) {
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(3600));
    loop {
        tick.tick().await;
        let Some(days) = ctx.module_config::<SecurityConfig>("security").stale_days.filter(|d| *d > 0) else { continue };
        let ids = stale_ids(&load(ctx.paths()).devices, days, ao_core::now_ms());
        for id in ids {
            if let Some(name) = remove_device(&ctx, &id) {
                ctx.timeline().warn("auth", format!("{name} was unpaired after {days} days without connecting"));
            }
        }
    }
}

// ---------- invites (pairing code created from an already-paired phone) ----------

const INVITE_TTL_MS: i64 = 5 * 60 * 1000;
static INVITE: OnceLock<Mutex<Option<String>>> = OnceLock::new();

async fn create_invite(State(ctx): State<Ctx>, axum::Extension(me): axum::Extension<AuthedDevice>) -> Json<serde_json::Value> {
    let code = six_digits();
    {
        let _g = lock();
        let mut s = load(ctx.paths());
        let now = ao_core::now_ms();
        s.cli_codes.retain(|_, e| *e > now);
        let mut cur = INVITE.get_or_init(Default::default).lock();
        if let Some(old) = cur.replace(code.clone()) {
            s.cli_codes.remove(&old);
        }
        s.cli_codes.insert(code.clone(), now + INVITE_TTL_MS);
        save(ctx.paths(), &s);
    }
    let port = ctx.config().port;
    let host = lan_ip().unwrap_or_else(|| "localhost".into());
    let url = format!("http://{host}:{port}/#/pair?code={code}");
    ctx.timeline().info("auth", format!("Pairing invite created from {}", me.name));
    Json(json!({ "code": code, "expires_in": INVITE_TTL_MS / 1000, "url": url }))
}

async fn cancel_invite(State(ctx): State<Ctx>) -> Json<serde_json::Value> {
    if let Some(code) = INVITE.get_or_init(Default::default).lock().take() {
        let _g = lock();
        let mut s = load(ctx.paths());
        s.cli_codes.remove(&code);
        save(ctx.paths(), &s);
    }
    Json(json!({ "ok": true }))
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
        .route("/devices/{id}", delete(revoke_device).patch(rename_device))
        .route("/pair/invite", post(create_invite).delete(cancel_invite))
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
    let ip = lan_ip().unwrap_or_else(|| "localhost".into());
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify() {
        assert_eq!(classify_network("192.168.1.42"), "lan");
        assert_eq!(classify_network("10.0.0.2"), "lan");
        assert_eq!(classify_network("127.0.0.1"), "lan");
        assert_eq!(classify_network("::ffff:192.168.1.5"), "lan");
        assert_eq!(classify_network("100.101.4.22"), "tailscale");
        assert_eq!(classify_network("100.128.0.1"), "remote");
        assert_eq!(classify_network("fd7a:115c:a1e0::1"), "tailscale");
        assert_eq!(classify_network("fe80::1"), "lan");
        assert_eq!(classify_network("203.0.113.18"), "remote");
        assert_eq!(classify_network("garbage"), "remote");
    }

    #[test]
    fn client_ip_trusts_xff_only_from_loopback() {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-for", HeaderValue::from_static("100.88.12.4, 127.0.0.1"));
        let lo: std::net::SocketAddr = "127.0.0.1:5000".parse().unwrap();
        let lan: std::net::SocketAddr = "192.168.1.9:5000".parse().unwrap();
        let mapped: std::net::SocketAddr = "[::ffff:192.168.1.9]:5000".parse().unwrap();
        assert_eq!(client_ip(Some(lo), &h).as_deref(), Some("100.88.12.4"));
        assert_eq!(client_ip(Some(lan), &h).as_deref(), Some("192.168.1.9"));
        assert_eq!(client_ip(Some(mapped), &HeaderMap::new()).as_deref(), Some("192.168.1.9"));
        assert_eq!(client_ip(None, &h), None);
    }

    #[test]
    fn device_names() {
        assert_eq!(valid_device_name("  iPad  ").unwrap(), "iPad");
        assert!(valid_device_name("   ").is_err());
        assert!(valid_device_name(&"x".repeat(41)).is_err());
        assert!(valid_device_name("a\nb").is_err());
    }

    #[test]
    fn stale() {
        let d = |id: &str, seen: i64| Device { id: id.into(), name: id.into(), token_hash: String::new(), created: 0, last_seen: seen, user_agent: String::new(), last_ip: None };
        let day = 86_400_000;
        let ids = stale_ids(&[d("a", 100 * day), d("b", 60 * day)], 30, 100 * day);
        assert_eq!(ids, vec!["b".to_string()]);
    }
}
