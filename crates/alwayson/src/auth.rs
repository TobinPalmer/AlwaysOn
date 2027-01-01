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
    /// Permission categories this device may NOT use (`camera` | `mic` | `screen`); empty = all.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub denied: Vec<String>,
}

/// Permission categories a device can be denied (enforced in [`require_auth`]).
pub const PERMISSIONS: [&str; 3] = ["camera", "mic", "screen"];

impl Device {
    fn permissions(&self) -> serde_json::Value {
        let mut m = serde_json::Map::new();
        for p in PERMISSIONS {
            m.insert(p.into(), json!(!self.denied.iter().any(|d| d == p)));
        }
        m.into()
    }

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
            "permissions": self.permissions(),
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
    /// Addresses whose pairing requests are refused (`pairing.block`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    blocked: Vec<BlockedIp>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BlockedIp {
    ip: String,
    at: i64,
    #[serde(default)]
    by: Option<String>,
}

/// Canonical form of a single IP address (IPv4-mapped IPv6 folded to IPv4); `None` if invalid.
pub fn normalize_ip(raw: &str) -> Option<String> {
    let ip: std::net::IpAddr = raw.trim().trim_start_matches('[').trim_end_matches(']').parse().ok()?;
    let ip = match ip {
        std::net::IpAddr::V6(v6) => v6.to_ipv4_mapped().map(std::net::IpAddr::V4).unwrap_or(ip),
        p => p,
    };
    Some(ip.to_string())
}

fn is_blocked(paths: &Paths, ip: Option<&str>) -> bool {
    let Some(ip) = ip.and_then(normalize_ip) else { return false };
    load(paths).blocked.iter().any(|b| b.ip == ip)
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

/// Refusal for blocked addresses: deliberately vague, no toast, no timeline spam.
fn blocked_refusal(ip: Option<&str>) -> ApiError {
    tracing::info!("pairing attempt from blocked address {}", ip.unwrap_or("?"));
    ApiError::Conflict("Pairing isn't available from this network.".into())
}

async fn pair_request(
    State(ctx): State<Ctx>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Json(b): Json<RequestBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let ip = client_ip(Some(peer), &headers);
    if is_blocked(ctx.paths(), ip.as_deref()) {
        return Err(blocked_refusal(ip.as_deref()));
    }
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

async fn pair_confirm(
    State(ctx): State<Ctx>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Json(b): Json<ConfirmBody>,
) -> ApiResult<Response> {
    let ip = client_ip(Some(peer), &headers);
    if is_blocked(ctx.paths(), ip.as_deref()) {
        return Err(blocked_refusal(ip.as_deref()));
    }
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
        last_ip: ip,
        denied: Vec::new(),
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

/// Whether a request on a *public* route carries a valid device token (no side effects).
pub fn is_paired(ctx: &Ctx, req: &Request) -> bool {
    presented_token(req).is_some_and(|t| {
        let h = hash(&t);
        load(ctx.paths()).devices.iter().any(|d| d.token_hash == h)
    })
}

pub fn can_issue(ctx: &Ctx, id: &str) -> bool {
    load(ctx.paths()).devices.iter().any(|d| d.id == id && d.denied.is_empty())
}

/// Per device: when last_seen was last written.
static LAST_SEEN_FLUSH: OnceLock<Mutex<HashMap<String, i64>>> = OnceLock::new();

pub async fn require_auth(State(ctx): State<Ctx>, mut req: Request, next: Next) -> Result<Response, ApiError> {
    let token = presented_token(&req).ok_or(ApiError::Unauthorized)?;
    if token.starts_with("ao_") {
        return crate::tokens::authorize(ctx, req, next, &token).await;
    }
    let h = hash(&token);
    let store = load(ctx.paths());
    let dev = store.devices.iter().find(|d| d.token_hash == h).cloned().ok_or(ApiError::Unauthorized)?;
    if !dev.denied.is_empty() && req.uri().path().trim_start_matches("/api/v1").starts_with("/tokens") {
        return Ok((axum::http::StatusCode::FORBIDDEN, Json(json!({"error":"An unrestricted paired device is required","code":"forbidden"}))).into_response());
    }
    if let Some(cat) = permission_for_path(req.uri().path()) {
        if dev.denied.iter().any(|d| d == cat) {
            let what = if cat == "mic" { "microphone" } else { cat };
            let body = json!({ "error": format!("{} isn't allowed to use the {what}.", dev.name), "code": "forbidden", "permission": cat });
            return Ok((axum::http::StatusCode::FORBIDDEN, Json(body)).into_response());
        }
    }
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

/// Which permission category a request path needs (pure). Only routes that capture the camera,
/// microphone or screen *contents* are covered; lists (`/camera/devices`, `/screen/monitors`) stay open.
pub fn permission_for_path(path: &str) -> Option<&'static str> {
    let p = path.strip_prefix("/api/v1").unwrap_or(path).trim_end_matches('/');
    match p {
        "/camera/snapshot" | "/stream/camera" | "/actions/camera.snapshot" => Some("camera"),
        "/stream/mic" => Some("mic"),
        // CPX shows full account identities and interactive sign-in prompts.
        "/usage/cpx" | "/usage/cpx/session" => Some("screen"),
        "/screen/shot" | "/stream/screen" | "/actions/screen.screenshot" => Some("screen"),
        _ => None,
    }
}

/// `{camera?, mic?, screen?}`: `false` denies, `true` allows again, absent = unchanged.
#[derive(Debug, Default, Deserialize)]
pub struct PermPatch {
    pub camera: Option<bool>,
    pub mic: Option<bool>,
    pub screen: Option<bool>,
}

impl PermPatch {
    fn entries(&self) -> [(&'static str, Option<bool>); 3] {
        [("camera", self.camera), ("mic", self.mic), ("screen", self.screen)]
    }
    fn is_empty(&self) -> bool {
        self.entries().iter().all(|(_, v)| v.is_none())
    }
}

/// Apply a permission patch to a deny list (pure). Returns `(newly denied, newly allowed)`.
pub fn apply_permissions(denied: &mut Vec<String>, patch: &PermPatch) -> (Vec<&'static str>, Vec<&'static str>) {
    let (mut off, mut on) = (Vec::new(), Vec::new());
    for (k, v) in patch.entries() {
        let has = denied.iter().any(|d| d == k);
        match v {
            Some(false) if !has => {
                denied.push(k.to_string());
                off.push(k);
            }
            Some(true) if has => {
                denied.retain(|d| d != k);
                on.push(k);
            }
            _ => {}
        }
    }
    denied.sort();
    (off, on)
}

/// Find a device by id, or by (case-insensitive) name when unambiguous (pure).
fn find_device(devices: &[Device], key: &str) -> Result<usize, String> {
    let key = key.trim();
    if let Some(i) = devices.iter().position(|d| d.id == key) {
        return Ok(i);
    }
    let hits: Vec<usize> = devices.iter().enumerate().filter(|(_, d)| d.name.eq_ignore_ascii_case(key)).map(|(i, _)| i).collect();
    match hits.as_slice() {
        [i] => Ok(*i),
        [] => Err(format!("No paired device called {key}")),
        _ => Err(format!("Several devices are called {key}; use the device id")),
    }
}

fn permission_sentence(name: &str, off: &[&str], on: &[&str]) -> String {
    let list = |v: &[&str]| v.iter().map(|p| if *p == "mic" { "microphone" } else { p }).collect::<Vec<_>>().join(", ");
    match (off.is_empty(), on.is_empty()) {
        (false, true) => format!("{name} can no longer use the {}", list(off)),
        (true, false) => format!("{name} can use the {} again", list(on)),
        _ => format!("{name} can no longer use the {}; can use the {} again", list(off), list(on)),
    }
}

/// Change a device's permissions (by id or name). Returns the device JSON.
fn set_permissions(ctx: &Ctx, key: &str, patch: &PermPatch, me: Option<&str>) -> ApiResult<serde_json::Value> {
    if patch.is_empty() {
        return Err(ApiError::bad("Give at least one of camera, mic, screen"));
    }
    let _g = lock();
    let mut s = load(ctx.paths());
    let i = find_device(&s.devices, key).map_err(ApiError::NotFound)?;
    let (off, on) = apply_permissions(&mut s.devices[i].denied, patch);
    let out = s.devices[i].to_json(me);
    let name = s.devices[i].name.clone();
    if !off.is_empty() || !on.is_empty() {
        save(ctx.paths(), &s);
        drop(_g);
        ctx.timeline().info("auth", permission_sentence(&name, &off, &on));
    }
    Ok(out)
}

#[derive(Deserialize)]
struct RenameBody {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    permissions: Option<PermPatch>,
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
    if b.name.is_none() && b.permissions.is_none() {
        return Err(ApiError::bad("Nothing to change"));
    }
    let mut out = None;
    if let Some(p) = b.permissions.as_ref().filter(|p| !p.is_empty()) {
        out = Some(set_permissions(&ctx, &id, p, Some(&me.id))?);
    }
    let Some(raw) = b.name.as_deref() else {
        return out.map(Json).ok_or_else(|| ApiError::bad("Nothing to change"));
    };
    let name = valid_device_name(raw).map_err(ApiError::bad)?;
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

/// Invalidate every outstanding pairing code (phone requests, CLI codes, invites). Paired devices
/// are untouched. Returns how many codes were live.
fn revoke_codes(ctx: &Ctx) -> usize {
    let n_pending = {
        let mut p = pending();
        let n = p.len();
        p.clear();
        n
    };
    INVITE.get_or_init(Default::default).lock().take();
    let _g = lock();
    let mut s = load(ctx.paths());
    let now = ao_core::now_ms();
    let n_cli = s.cli_codes.values().filter(|e| **e > now).count();
    if !s.cli_codes.is_empty() {
        s.cli_codes.clear();
        save(ctx.paths(), &s);
    }
    drop(_g);
    let n = n_pending + n_cli;
    ctx.timeline().info("auth", format!("Pairing codes revoked ({n})"));
    n
}

fn block_ip(ctx: &Ctx, raw: &str, by: Option<&str>) -> ApiResult<serde_json::Value> {
    let ip = normalize_ip(raw).ok_or_else(|| ApiError::bad("Not an IP address"))?;
    let _g = lock();
    let mut s = load(ctx.paths());
    if !s.blocked.iter().any(|b| b.ip == ip) {
        if s.blocked.len() >= 500 {
            return Err(ApiError::Conflict("Block list is full (500); remove some first".into()));
        }
        s.blocked.push(BlockedIp { ip: ip.clone(), at: ao_core::now_ms(), by: by.map(str::to_string) });
        save(ctx.paths(), &s);
        drop(_g);
        ctx.timeline().info("auth", format!("Blocked pairing from {ip}"));
    }
    Ok(json!({ "ok": true, "ip": ip }))
}

fn blocked_json(s: &Store) -> serde_json::Value {
    let list: Vec<_> = s.blocked.iter().map(|b| json!({ "ip": b.ip, "at": b.at, "by": b.by, "network": classify_network(&b.ip) })).collect();
    json!({ "blocked": list })
}

async fn list_blocked(State(ctx): State<Ctx>) -> Json<serde_json::Value> {
    Json(blocked_json(&load(ctx.paths())))
}

#[derive(Deserialize)]
struct BlockBody {
    ip: String,
}

async fn post_blocked(State(ctx): State<Ctx>, axum::Extension(me): axum::Extension<AuthedDevice>, Json(b): Json<BlockBody>) -> ApiResult<Json<serde_json::Value>> {
    block_ip(&ctx, &b.ip, Some(&me.name)).map(Json)
}

async fn delete_blocked(State(ctx): State<Ctx>, AxPath(raw): AxPath<String>) -> ApiResult<Json<serde_json::Value>> {
    let ip = normalize_ip(&raw).ok_or_else(|| ApiError::bad("Not an IP address"))?;
    let _g = lock();
    let mut s = load(ctx.paths());
    let before = s.blocked.len();
    s.blocked.retain(|b| b.ip != ip);
    if s.blocked.len() == before {
        return Err(ApiError::NotFound(format!("{ip} isn't blocked")));
    }
    save(ctx.paths(), &s);
    drop(_g);
    ctx.timeline().info("auth", format!("Unblocked pairing from {ip}"));
    Ok(Json(json!({ "ok": true })))
}

async fn post_revoke(State(ctx): State<Ctx>) -> Json<serde_json::Value> {
    Json(json!({ "ok": true, "revoked": revoke_codes(&ctx) }))
}

/// Actions used by the timeline's quick fixes.
pub fn register_actions(ctx: &Ctx) {
    use ao_core::actions::spec;
    let a = ctx.actions();
    a.register(
        spec("pairing.block", "Block pairing requests from an address").args(json!({ "ip": "IPv4/IPv6 address" })).danger(),
        |c, a: serde_json::Value| async move {
            let ip = a.get("ip").and_then(|v| v.as_str()).ok_or_else(|| ApiError::bad("ip is required"))?;
            block_ip(&c, ip, None)
        },
    );
    a.register(spec("pairing.revoke_codes", "Invalidate every outstanding pairing code (paired devices stay signed in)"), |c, _a| async move {
        Ok(json!({ "ok": true, "revoked": revoke_codes(&c) }))
    });
    a.register(
        spec("devices.set_permission", "Change whether a paired device may use the camera, microphone or screen")
            .args(json!({ "device": "device id or name", "camera": "bool?", "mic": "bool?", "screen": "bool?" }))
            .danger(),
        |c, a: serde_json::Value| async move {
            let key = a.get("device").and_then(|v| v.as_str()).ok_or_else(|| ApiError::bad("device is required"))?.to_string();
            let patch: PermPatch = serde_json::from_value(a)?;
            let dev = set_permissions(&c, &key, &patch, None)?;
            Ok(json!({ "ok": true, "device": dev }))
        },
    );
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
        .route("/pair/revoke", post(post_revoke))
        .route("/pair/blocked", get(list_blocked).post(post_blocked))
        .route("/pair/blocked/{ip}", delete(delete_blocked))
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
        let d = |id: &str, seen: i64| Device { id: id.into(), name: id.into(), token_hash: String::new(), created: 0, last_seen: seen, user_agent: String::new(), last_ip: None, denied: vec![] };
        let day = 86_400_000;
        let ids = stale_ids(&[d("a", 100 * day), d("b", 60 * day)], 30, 100 * day);
        assert_eq!(ids, vec!["b".to_string()]);
    }

    #[test]
    fn ips() {
        assert_eq!(normalize_ip(" 192.168.1.4 ").as_deref(), Some("192.168.1.4"));
        assert_eq!(normalize_ip("::ffff:10.0.0.1").as_deref(), Some("10.0.0.1"));
        assert_eq!(normalize_ip("[fe80::1]").as_deref(), Some("fe80::1"));
        assert_eq!(normalize_ip("10.0.0.0/8"), None);
        assert_eq!(normalize_ip("example.com"), None);
    }

    #[test]
    fn permission_paths() {
        assert_eq!(permission_for_path("/camera/snapshot"), Some("camera"));
        assert_eq!(permission_for_path("/api/v1/stream/camera"), Some("camera"));
        assert_eq!(permission_for_path("/stream/mic"), Some("mic"));
        assert_eq!(permission_for_path("/screen/shot"), Some("screen"));
        assert_eq!(permission_for_path("/actions/screen.screenshot"), Some("screen"));
        assert_eq!(permission_for_path("/api/v1/usage/cpx/session"), Some("screen"));
        assert_eq!(permission_for_path("/usage/cpx"), Some("screen"));
        assert_eq!(permission_for_path("/camera/devices"), None);
        assert_eq!(permission_for_path("/stream/talk"), None);
    }

    #[test]
    fn permission_patch() {
        let mut denied = vec![];
        let (off, on) = apply_permissions(&mut denied, &PermPatch { camera: Some(false), mic: Some(true), screen: None });
        assert_eq!((off, on), (vec!["camera"], vec![]));
        assert_eq!(denied, vec!["camera".to_string()]);
        let (off, on) = apply_permissions(&mut denied, &PermPatch { camera: Some(false), screen: Some(false), ..Default::default() });
        assert_eq!((off, on), (vec!["screen"], vec![]));
        let (off, on) = apply_permissions(&mut denied, &PermPatch { camera: Some(true), ..Default::default() });
        assert_eq!((off, on), (vec![], vec!["camera"]));
        assert_eq!(denied, vec!["screen".to_string()]);
        assert_eq!(permission_sentence("iPad", &["camera", "mic"], &[]), "iPad can no longer use the camera, microphone");
    }

    #[test]
    fn device_lookup() {
        let d = |id: &str, name: &str| Device { id: id.into(), name: name.into(), token_hash: String::new(), created: 0, last_seen: 0, user_agent: String::new(), last_ip: None, denied: vec![] };
        let list = [d("a1", "iPhone"), d("b2", "iPad"), d("c3", "ipad")];
        assert_eq!(find_device(&list, "a1"), Ok(0));
        assert_eq!(find_device(&list, "IPHONE"), Ok(0));
        assert!(find_device(&list, "iPad").is_err());
        assert!(find_device(&list, "Pixel").is_err());
    }
}
