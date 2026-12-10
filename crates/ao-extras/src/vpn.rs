//! VPN status (topic `vpn`): IPVanish like Zebar's ipvanish-status.ps1 plus Windows RAS / NetworkManager
//! profiles. Connect/disconnect through the OS dialer.
use crate::platform;
use ao_core::actions::spec;
use ao_core::timeline::Level;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct VpnConfig {
    pub enabled: bool,
    /// Poll interval while someone is subscribed.
    pub interval_s: u64,
    /// Poll interval when nobody watches (still tracks state changes for the timeline).
    pub idle_interval_s: u64,
}

impl Default for VpnConfig {
    fn default() -> Self {
        Self { enabled: true, interval_s: 15, idle_interval_s: 120 }
    }
}

/// Summarize the platform status into the topic payload.
fn shape(raw: Value) -> Value {
    let ip = &raw["ipvanish"];
    let profiles = raw["profiles"].as_array().cloned().unwrap_or_default();
    let other = profiles.iter().find(|p| p["status"] == "Connected");
    let connected = ip["connected"].as_bool().unwrap_or(false) || other.is_some();
    let name = if ip["connected"].as_bool().unwrap_or(false) {
        Some("IPVanish".to_string())
    } else {
        other.and_then(|p| p["name"].as_str()).map(String::from)
    };
    json!({
        "connected": connected,
        "name": name,
        "ipvanish": ip,
        "profiles": profiles,
        "updated_ms": now_ms(),
    })
}

/// When the current connection started: carried over while the same connection stays up, `now` when a
/// connect is observed, null when it was already up before the agent first looked.
fn since_ms(prev: Option<&Value>, v: &Value, now: i64) -> Value {
    if v["connected"].as_bool() != Some(true) {
        return Value::Null;
    }
    match prev.filter(|p| p.get("connected").is_some()) {
        None => Value::Null,
        Some(p) if p["connected"].as_bool() == Some(true) && p["name"] == v["name"] => p.get("since_ms").cloned().unwrap_or(Value::Null),
        Some(_) => json!(now),
    }
}

pub async fn refresh(ctx: &Ctx) -> ApiResult<Value> {
    let raw = platform::vpn_status().await?;
    let mut v = shape(raw);
    let prev = ctx.hub().latest("vpn");
    v["since_ms"] = since_ms(prev.as_deref(), &v, now_ms());
    if let Some(p) = prev.as_ref().filter(|p| p.get("connected").is_some()) {
        if p["connected"] != v["connected"] {
            if v["connected"].as_bool() == Some(true) {
                let loc = v["ipvanish"]["country"].as_str().filter(|s| !s.is_empty()).map(|c| format!(" ({c})")).unwrap_or_default();
                ctx.timeline().push("vpn", Level::Success, format!("VPN connected: {}{loc}", v["name"].as_str().unwrap_or("VPN")), None);
            } else {
                ctx.timeline().push("vpn", Level::Warning, "VPN disconnected", None);
            }
        }
    }
    ctx.hub().publish("vpn", &v);
    Ok(v)
}

#[derive(Deserialize, Default)]
struct NameReq {
    #[serde(default)]
    name: Option<String>,
}

async fn after_change(ctx: Ctx) {
    // RAS takes a few seconds; refresh a couple of times so the UI follows.
    for s in [3u64, 8, 20] {
        tokio::time::sleep(Duration::from_secs(s)).await;
        let _ = refresh(&ctx).await;
    }
}

async fn connect(ctx: &Ctx, name: Option<String>) -> ApiResult<Value> {
    let r = platform::vpn_connect(name.as_deref()).await?;
    ctx.timeline().info("vpn", format!("VPN connect requested: {}", name.as_deref().unwrap_or("IPVanish")));
    tokio::spawn(after_change(ctx.clone()));
    Ok(r)
}

async fn disconnect(ctx: &Ctx, name: Option<String>) -> ApiResult<Value> {
    let name = name.or_else(|| ctx.hub().latest("vpn").and_then(|v| v["name"].as_str().map(String::from)));
    let r = platform::vpn_disconnect(name.as_deref()).await?;
    tokio::spawn(after_change(ctx.clone()));
    Ok(r)
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/vpn", get(h_get))
        .route("/vpn/refresh", post(h_refresh))
        .route("/vpn/connect", post(h_connect))
        .route("/vpn/disconnect", post(h_disconnect))
        .route("/vpn/open", post(h_open))
}

async fn h_get(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    if let Some(v) = ctx.hub().latest("vpn") {
        return Ok(Json((*v).clone()));
    }
    Ok(Json(refresh(&ctx).await?))
}
async fn h_refresh(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(refresh(&ctx).await?))
}
async fn h_connect(State(ctx): State<Ctx>, body: Option<Json<NameReq>>) -> ApiResult<Json<Value>> {
    Ok(Json(connect(&ctx, body.map(|b| b.0).unwrap_or_default().name).await?))
}
async fn h_disconnect(State(ctx): State<Ctx>, body: Option<Json<NameReq>>) -> ApiResult<Json<Value>> {
    Ok(Json(disconnect(&ctx, body.map(|b| b.0).unwrap_or_default().name).await?))
}
async fn h_open(State(_ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(platform::vpn_open_app().await?))
}

fn arg_name(a: &Value) -> Option<String> {
    a["name"].as_str().filter(|s| !s.is_empty()).map(String::from)
}

pub fn start(ctx: &Ctx) {
    let c: VpnConfig = ctx.module_config("vpn");
    if !c.enabled {
        ctx.set_cap("vpn", false);
        return;
    }
    // optimistic until the first probe says otherwise
    ctx.set_cap("vpn", cfg!(any(windows, target_os = "linux", target_os = "macos")));
    let a = ctx.actions();
    a.register(spec("vpn.connect", "Connect the VPN").args(json!({"name": "profile name (default IPVanish)"})), |ctx, a: Value| async move {
        connect(&ctx, arg_name(&a)).await
    });
    a.register(spec("vpn.disconnect", "Disconnect the VPN").args(json!({"name": "profile name (default: the connected one)"})), |ctx, a: Value| async move {
        disconnect(&ctx, arg_name(&a)).await
    });
    a.register(spec("vpn.refresh", "Refresh VPN status"), |ctx, _| async move { refresh(&ctx).await });
    let ctx = ctx.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(4)).await;
        let mut failures = 0u32;
        loop {
            match refresh(&ctx).await {
                Ok(v) => {
                    failures = 0;
                    let any = v["ipvanish"]["installed"].as_bool().unwrap_or(false) || v["profiles"].as_array().is_some_and(|p| !p.is_empty());
                    ctx.set_cap("vpn", any);
                }
                Err(ApiError::Unsupported(_)) => {
                    ctx.set_cap("vpn", false);
                    return;
                }
                Err(e) => {
                    failures += 1;
                    tracing::debug!("vpn status: {e}");
                }
            }
            let c: VpnConfig = ctx.module_config("vpn");
            let secs = if ctx.hub().receiver_count() > 0 { c.interval_s } else { c.idle_interval_s };
            tokio::time::sleep(Duration::from_secs(secs.max(5) * (1 + failures.min(4) as u64))).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn since_tracking() {
        let on = json!({"connected": true, "name": "IPVanish"});
        let off = json!({"connected": false, "name": null});
        assert_eq!(since_ms(None, &on, 5), Value::Null); // already up at first look
        assert_eq!(since_ms(Some(&off), &on, 5), json!(5)); // connect observed
        let up = json!({"connected": true, "name": "IPVanish", "since_ms": 5});
        assert_eq!(since_ms(Some(&up), &on, 9), json!(5)); // carried over
        let other = json!({"connected": true, "name": "Work"});
        assert_eq!(since_ms(Some(&up), &other, 9), json!(9)); // switched connection
        assert_eq!(since_ms(Some(&up), &off, 9), Value::Null);
    }
}
