//! Multi-computer support: a stable machine id, CORS for PWAs served by a sibling agent, and a
//! tiny status summary the phone's "Computers" overview polls on every paired computer.
//!
//! The PWA is served by one agent (e.g. `https://laptop.tailnet.ts.net`) but talks to every paired
//! agent directly with that agent's bearer token, so each agent must accept cross-origin requests
//! from the other agents' origins. Credentials are bearer tokens (never cookies) so CORS runs with
//! `allow_credentials = false`; a hostile page that learns nothing but the origin rule still can't
//! do anything without a token.

use std::sync::OnceLock;
use std::time::Duration;

use ao_core::Ctx;
use axum::extract::State;
use axum::http::{header, HeaderName, HeaderValue, Method};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use tower_http::cors::{AllowOrigin, CorsLayer};

// ───────────────────────────── machine id ─────────────────────────────

static MACHINE_ID: OnceLock<String> = OnceLock::new();

/// Random v4 UUID persisted in `<data>/machine-id` on first use. Stable across restarts and
/// renames; identifies *this install* to the PWA's computers registry (dedupes a computer reached
/// through two URLs). It is not derived from hardware, so it leaks nothing about the machine.
pub fn machine_id(ctx: &Ctx) -> &'static str {
    MACHINE_ID.get_or_init(|| {
        let path = ctx.paths().data.join("machine-id");
        if let Ok(s) = std::fs::read_to_string(&path) {
            let s = s.trim();
            if valid_id(s) {
                return s.to_string();
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        if let Err(e) = std::fs::write(&path, &id) {
            tracing::warn!("cannot persist machine id to {}: {e}", path.display());
        }
        id
    })
}

fn valid_id(s: &str) -> bool {
    (8..=64).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

// ───────────────────────────── CORS ─────────────────────────────

/// `[server]` section of config.toml.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct ServerCfg {
    /// Extra origins allowed to call the API cross-origin, e.g. `["https://ao.example.com"]`.
    /// A leading `*.` in the host matches any subdomain (`"https://*.example.com"`).
    pub allowed_origins: Vec<String>,
}

/// Built-in rule: any Tailscale MagicDNS name over HTTPS, and loopback dev servers.
fn builtin_allowed(origin: &str) -> bool {
    let Some((scheme, rest)) = origin.split_once("://") else { return false };
    let (host, port) = split_host_port(rest);
    if host.is_empty() || rest.contains('/') {
        return false;
    }
    match scheme {
        "https" => (host.ends_with(".ts.net") && host.len() > ".ts.net".len() && valid_host(host)) || host == "localhost",
        "http" => (host == "localhost" || host == "127.0.0.1") && port.is_none_or(|p| p.parse::<u16>().is_ok()),
        _ => false,
    }
}

fn split_host_port(rest: &str) -> (&str, Option<&str>) {
    match rest.rsplit_once(':') {
        Some((h, p)) if !h.contains(']') || h.ends_with(']') => (h, Some(p)),
        _ => (rest, None),
    }
}

fn valid_host(h: &str) -> bool {
    h.split('.').all(|l| !l.is_empty() && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
}

/// Matches one `allowed_origins` entry (exact, case-insensitive, or `scheme://*.domain[:port]`).
fn pattern_matches(pattern: &str, origin: &str) -> bool {
    let pattern = pattern.trim().trim_end_matches('/').to_ascii_lowercase();
    if pattern == "*" {
        return true;
    }
    if pattern == origin {
        return true;
    }
    let (Some((ps, prest)), Some((os, orest))) = (pattern.split_once("://"), origin.split_once("://")) else { return false };
    if ps != os {
        return false;
    }
    match prest.strip_prefix("*.") {
        Some(suffix) => orest.ends_with(&format!(".{suffix}")) && !orest[..orest.len() - suffix.len() - 1].contains('/'),
        None => false,
    }
}

pub fn origin_allowed(origin: &str, extra: &[String]) -> bool {
    let origin = origin.to_ascii_lowercase();
    builtin_allowed(&origin) || extra.iter().any(|p| pattern_matches(p, &origin))
}

/// Outermost layer: answers preflights and tags responses for allowed origins. The config is read
/// per request (cheap clone of a small Vec) so edits to `[server] allowed_origins` apply live.
pub fn cors_layer(ctx: &Ctx) -> CorsLayer {
    let ctx = ctx.clone();
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin: &HeaderValue, _| {
            let Ok(o) = origin.to_str() else { return false };
            let extra = ctx.module_config::<ServerCfg>("server").allowed_origins;
            origin_allowed(o, &extra)
        }))
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::PATCH, Method::DELETE, Method::OPTIONS])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::ACCEPT, header::CACHE_CONTROL, HeaderName::from_static("last-event-id")])
        .expose_headers([header::CONTENT_DISPOSITION, header::CONTENT_LENGTH, header::RETRY_AFTER])
        .max_age(Duration::from_secs(86_400))
        // Vercel is a public origin while a Tailscale MagicDNS name resolves to a private
        // 100.x address. Chromium-based clients send a Private Network Access preflight for
        // that hosted-to-tailnet fetch, even though direct navigation to the URL works.
        .allow_private_network(true)
}

// ───────────────────────────── /summary ─────────────────────────────

fn f(v: &Value, path: &[&str]) -> Value {
    let mut cur = v;
    for p in path {
        match cur.get(p) {
            Some(x) => cur = x,
            None => return Value::Null,
        }
    }
    cur.clone()
}

/// MACs this machine can be woken on (wired first). Taken from the cached `network` topic.
pub(crate) fn wake_macs(net: Option<&Value>) -> Vec<Value> {
    let Some(ifaces) = net.and_then(|n| n.get("interfaces")).and_then(|i| i.as_array()) else { return vec![] };
    let mut out: Vec<(u8, Value)> = ifaces
        .iter()
        .filter_map(|i| {
            let mac = i.get("mac")?.as_str()?;
            let kind = i.get("kind").and_then(|k| k.as_str()).unwrap_or("other");
            let rank = match kind {
                "ethernet" => 0,
                "wifi" => 1,
                _ => return None,
            };
            Some((rank, json!({ "mac": mac, "kind": kind, "name": i.get("name") })))
        })
        .collect();
    out.sort_by_key(|(r, _)| *r);
    out.into_iter().map(|(_, v)| v).collect()
}

/// `GET /summary` (authed): one small object per computer for the phone's Computers overview —
/// identity, headline load/temps, battery, miner state and wake info — straight from the hub cache
/// (no sampling work). Polled every few seconds for *background* computers instead of a socket.
pub async fn summary(State(ctx): State<Ctx>) -> Json<Value> {
    let cfg = ctx.config();
    let hub = ctx.hub();
    let sys = hub.latest("system");
    let miner = hub.latest("miner");
    let net = hub.latest("network");
    let caps = ctx.caps();
    let s = sys.as_deref().cloned().unwrap_or(Value::Null);
    let gpu = s.get("gpu").and_then(|g| g.as_array()).and_then(|g| g.first()).map(|g| {
        json!({ "name": g.get("name"), "usage": g.get("usage"), "temp_c": g.get("temp_c"), "power_w": g.get("power_w") })
    });
    let battery = s.get("battery").filter(|b| !b.is_null()).map(|b| {
        json!({ "percent": b.get("percent"), "state": b.get("state"), "plugged": b.get("plugged"), "time_to_empty_s": b.get("time_to_empty_s"), "time_to_full_s": b.get("time_to_full_s") })
    });
    let miner = miner.as_deref().map(|m| {
        let coins: Vec<Value> = m.get("coins").and_then(|c| c.as_array()).map(|c| c.iter().map(|c| json!({ "id": c.get("id"), "symbol": c.get("symbol"), "device": c.get("device"), "state": c.get("state"), "hashrate_text": c.get("hashrate_text") })).collect()).unwrap_or_default();
        json!({ "state": m.get("state"), "message": m.get("message"), "power_w": m.get("power_w"), "coins": coins, "net_daily_usd": f(m, &["earnings", "net_daily_usd"]) })
    });
    let started = ctx.started_ms();
    let macs = wake_macs(net.as_deref());
    Json(json!({
        "machine_id": machine_id(&ctx),
        "name": cfg.name.clone().unwrap_or_else(ao_core::os::hostname),
        "hostname": ao_core::os::hostname(),
        "platform": ao_core::os::OS,
        "version": env!("CARGO_PKG_VERSION"),
        "started": started,
        "uptime_s": s.get("uptime_s"),
        "idle_s": s.get("idle_s"),
        "cpu": { "usage": f(&s, &["cpu", "usage"]), "temp_c": f(&s, &["cpu", "temp_c"]), "name": f(&s, &["cpu", "name"]) },
        "mem": { "percent": f(&s, &["mem", "percent"]) },
        "gpu": gpu,
        "battery": battery,
        "miner": miner,
        "mac": macs.first().and_then(|m| m.get("mac")),
        "wake": { "macs": macs, "lan_ip": crate::auth::lan_ip() },
        "caps": {
            "miner": caps.get("miner").copied().unwrap_or(false),
            "battery": caps.get("battery").copied().unwrap_or(false),
            "gpu": caps.get("gpu").copied().unwrap_or(false),
            "wol": caps.get("wol").copied().unwrap_or(false),
        },
        "ts": s.get("ts").cloned().unwrap_or_else(|| json!(chrono::Utc::now().timestamp_millis())),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_origins() {
        let none: Vec<String> = vec![];
        assert!(origin_allowed("https://laptop-skoqrejg.tail072b74.ts.net", &none));
        assert!(origin_allowed("https://MacBook.tail072b74.ts.net", &none));
        assert!(origin_allowed("https://laptop.tail072b74.ts.net:8443", &none));
        assert!(origin_allowed("http://localhost:5173", &none));
        assert!(origin_allowed("http://localhost", &none));
        assert!(origin_allowed("https://localhost:5173", &none));
        assert!(origin_allowed("http://127.0.0.1:7777", &none));
        assert!(!origin_allowed("http://laptop.tail072b74.ts.net", &none));
        assert!(!origin_allowed("https://ts.net", &none));
        assert!(!origin_allowed("https://.ts.net", &none));
        assert!(!origin_allowed("https://evil.com", &none));
        assert!(!origin_allowed("https://ts.net.evil.com", &none));
        assert!(!origin_allowed("https://evilts.net", &none));
        assert!(!origin_allowed("http://localhost.evil.com", &none));
        assert!(!origin_allowed("http://192.168.1.10:7777", &none));
        assert!(!origin_allowed("null", &none));
        assert!(!origin_allowed("file://", &none));
    }

    #[test]
    fn configured_origins() {
        let extra = vec!["https://ao.example.com/".to_string(), "https://*.corp.dev".to_string(), "http://192.168.1.10:7777".into()];
        assert!(origin_allowed("https://ao.example.com", &extra));
        assert!(origin_allowed("https://a.b.corp.dev", &extra));
        assert!(origin_allowed("http://192.168.1.10:7777", &extra));
        assert!(!origin_allowed("https://corp.dev", &extra));
        assert!(!origin_allowed("http://a.corp.dev", &extra));
        assert!(!origin_allowed("https://ao.example.com.evil.io", &extra));
        assert!(!origin_allowed("http://192.168.1.10:7778", &extra));
    }

    #[test]
    fn ids() {
        assert!(valid_id("3f2b9c1e-7a1d-4c55-9f0e-2b6f1a7d8e90"));
        assert!(!valid_id(""));
        assert!(!valid_id("../../etc/passwd"));
    }

    #[test]
    fn macs_wired_first() {
        let net = json!({"interfaces": [
            {"name": "Wi-Fi", "kind": "wifi", "mac": "aa:aa:aa:aa:aa:aa"},
            {"name": "Tailscale", "kind": "vpn", "mac": null},
            {"name": "Ethernet", "kind": "ethernet", "mac": "bb:bb:bb:bb:bb:bb"},
            {"name": "vEthernet", "kind": "virtual", "mac": "cc:cc:cc:cc:cc:cc"}
        ]});
        let m = wake_macs(Some(&net));
        assert_eq!(m.len(), 2);
        assert_eq!(m[0]["mac"], "bb:bb:bb:bb:bb:bb");
    }
}
