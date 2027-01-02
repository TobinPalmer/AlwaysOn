//! VPN status (topic `vpn`): IPVanish like Zebar's ipvanish-status.ps1 plus Windows RAS / NetworkManager
//! profiles. Connect/disconnect through the OS dialer. IPVanish settings (kill switch, DNS protection, picked
//! location, OpenVPN UDP/TCP) and city names come from the app's own files (`ipvanish.rs`); public IP, leak test,
//! pings and history live in `vpn_tools.rs`.
use crate::ipvanish::{self, City, Settings};
use crate::revert::{self, Undo};
use crate::{platform, vpn_tools};
use ao_core::actions::spec;
use ao_core::timeline::Level;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct VpnConfig {
    pub enabled: bool,
    /// Poll interval while someone is subscribed.
    pub interval_s: u64,
    /// Poll interval when nobody watches (still tracks state changes for the timeline).
    pub idle_interval_s: u64,
    /// Preferred VPN profile ("CyberGhost", "IPVanish", or a system profile name).
    pub preferred_vpn: Option<String>,
    /// Connect `preferred_vpn` automatically when the agent starts.
    pub auto_connect_on_boot: bool,
}

impl Default for VpnConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            interval_s: 15,
            idle_interval_s: 120,
            preferred_vpn: None,
            auto_connect_on_boot: false,
        }
    }
}

/// Add what the IPVanish app's files know to the platform's `ipvanish` object: the picked (or connected)
/// location's city, the kill switch / DNS protection settings and the OpenVPN transport.
fn enrich(ip: &mut Value, s: Option<&Settings>, cat: Option<&[City]>) {
    if !ip.is_object() || ip["installed"].as_bool() != Some(true) {
        return;
    }
    ip["city"] = Value::Null;
    let Some(s) = s else { return };
    ip["kill_switch"] = json!(s.kill_switch);
    ip["dns_protection"] = json!(s.dns_protection);
    let proto = match ip["protocol"].as_str() {
        Some("openvpn") => s.protocol.clone().filter(|p| p.starts_with("openvpn")).or(Some("openvpn".into())),
        Some(p) => Some(p.to_string()),
        None => s.protocol.clone(),
    };
    ip["protocol"] = json!(proto);
    let connected = ip["connected"].as_bool() == Some(true);
    let pick = if connected { s.last.as_ref().or(s.selected.as_ref()) } else { s.selected.as_ref().or(s.last.as_ref()) };
    if let Some((cc, code)) = pick {
        let city = cat.and_then(|c| ipvanish::find_city(c, cc, code));
        ip["city"] = json!(city.map(|c| c.name.clone()));
        let current = ip["country_code"].as_str().unwrap_or_default();
        if !current.eq_ignore_ascii_case(cc) {
            if let Some(c) = city.filter(|c| !c.country.is_empty()) {
                ip["country_code"] = json!(cc);
                ip["country"] = json!(c.country);
            }
        }
    }
}

/// Summarize the platform status into the topic payload.
fn shape(raw: Value, s: Option<&Settings>, cat: Option<&[City]>) -> Value {
    let mut ip = raw["ipvanish"].clone();
    enrich(&mut ip, s, cat);
    let ip = &ip;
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
        "traffic": raw.get("traffic").cloned().unwrap_or(Value::Null),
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
    #[allow(unused_mut)]
    let mut raw = platform::vpn_status().await?;
    #[cfg(windows)]
    let cyberghost = {
        let (status, profile) = crate::cyberghost::status(ctx).await;
        if !profile.is_null() {
            if let Some(profiles) = raw["profiles"].as_array_mut() {
                profiles.retain(|p| p["name"] != crate::cyberghost::NAME);
                profiles.insert(0, profile);
            }
        }
        status
    };
    let (s, cat) = if raw["ipvanish"]["installed"].as_bool() == Some(true) { ipvanish::load().await } else { (None, None) };
    let mut v = shape(raw, s.as_ref(), cat.as_deref().map(Vec::as_slice));
    let cfg: VpnConfig = ctx.module_config("vpn");
    v["preferred"] = json!(cfg.preferred_vpn);
    #[cfg(windows)]
    {
        v["cyberghost"] = cyberghost;
    }
    #[cfg(target_os = "macos")]
    if let Some(profile)=v["profiles"].as_array().and_then(|items|items.iter().find(|p|p["name"]=="CyberGhost")) {
        v["cyberghost"]=json!({"ready":true,"native":true,"state":profile["status"],"connected":profile["status"]=="Connected","proto":"macOS","setup":null});
    }
    let prev = ctx.hub().latest("vpn");
    v["since_ms"] = since_ms(prev.as_deref(), &v, now_ms());
    if let Some(p) = prev.as_ref().filter(|p| p.get("connected").is_some()) {
        vpn_tools::record(p, &v);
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
    /// Lockout guard (connect only): undo unless `POST /vpn/revert/{token}/keep` within this many seconds.
    #[serde(default)]
    revert_after_s: Option<f64>,
}

async fn after_change(ctx: Ctx) {
    // RAS takes a few seconds; refresh a couple of times so the UI follows.
    for s in [3u64, 8, 20] {
        tokio::time::sleep(Duration::from_secs(s)).await;
        let _ = refresh(&ctx).await;
    }
}

fn resolve_default_name(ctx: &Ctx) -> Option<String> {
    let cfg: VpnConfig = ctx.module_config("vpn");
    if let Some(pref) = cfg.preferred_vpn.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        return Some(pref);
    }
    if let Some(latest) = ctx.hub().latest("vpn") {
        let cg_ready = latest["cyberghost"]["ready"].as_bool() == Some(true);
        let ipv_installed = latest["ipvanish"]["installed"].as_bool() == Some(true);
        if cg_ready && !ipv_installed {
            return Some(crate::cyberghost::NAME.into());
        }
    }
    None
}

async fn connect(ctx: &Ctx, name: Option<String>) -> ApiResult<Value> {
    let name = name.or_else(|| resolve_default_name(ctx));
    #[cfg(windows)]
    if name.as_deref() == Some(crate::cyberghost::NAME) {
        let result = crate::cyberghost::connect(ctx).await?;
        let _ = refresh(ctx).await;
        return Ok(result);
    }
    let r = platform::vpn_connect(name.as_deref()).await?;
    #[cfg(target_os = "macos")]
    let _ = refresh(ctx).await;
    ctx.timeline().info("vpn", format!("VPN connect requested: {}", name.as_deref().unwrap_or("IPVanish")));
    tokio::spawn(after_change(ctx.clone()));
    Ok(r)
}

pub(crate) async fn disconnect(ctx: &Ctx, name: Option<String>) -> ApiResult<Value> {
    let name = name.or_else(|| ctx.hub().latest("vpn").and_then(|v| v["name"].as_str().map(String::from)));
    #[cfg(windows)]
    if name.as_deref() == Some(crate::cyberghost::NAME) {
        let result = crate::cyberghost::disconnect().await?;
        let _ = refresh(ctx).await;
        return Ok(result);
    }
    let r = platform::vpn_disconnect(name.as_deref()).await?;
    #[cfg(target_os = "macos")]
    let _ = refresh(ctx).await;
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
        .route("/vpn/settings", get(h_settings).put(h_settings_put))
        .route("/vpn/cyberghost/config", get(h_cg_config).put(h_cg_config_put))
        .route("/vpn/cyberghost/test", post(h_cg_test))
        .merge(vpn_tools::router())
        .merge(revert::router())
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
    vpn_tools::note_request("phone");
    let b = body.map(|b| b.0).unwrap_or_default();
    // Keep the guarded operation alive even if changing the default route drops the request.
    if b.revert_after_s.is_some() {
        return tokio::spawn(async move { connect_with_revert(&ctx, b).await }).await.map_err(ApiError::internal)?;
    }
    connect_with_revert(&ctx, b).await
}
async fn connect_with_revert(ctx: &Ctx, b: NameReq) -> ApiResult<Json<Value>> {
    let target = b.name.clone().or_else(|| resolve_default_name(ctx));
    let was_up = ctx.hub().latest("vpn").is_some_and(|v| v["connected"].as_bool() == Some(true) && target.as_deref().is_none_or(|n| v["name"].as_str() == Some(n)));
    let r = connect(ctx, target.clone()).await?;
    let ticket = if was_up || r["already_connected"] == true {
        None
    } else {
        let label = format!("{} connected", target.as_deref().unwrap_or("IPVanish"));
        revert::arm(ctx, b.revert_after_s, "connect", &label, Undo::Disconnect { name: target })
    };
    Ok(Json(revert::merge(r, ticket)))
}
async fn h_disconnect(State(ctx): State<Ctx>, body: Option<Json<NameReq>>) -> ApiResult<Json<Value>> {
    vpn_tools::note_request("phone");
    Ok(Json(disconnect(&ctx, body.map(|b| b.0).unwrap_or_default().name).await?))
}
async fn h_open(State(_ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(platform::vpn_open_app().await?))
}

#[derive(Deserialize, Default)]
struct VpnSettingsUpdate {
    #[serde(default)]
    preferred_vpn: Option<String>,
    #[serde(default)]
    clear_preferred: bool,
    #[serde(default)]
    auto_connect_on_boot: Option<bool>,
}

async fn h_settings(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let c: VpnConfig = ctx.module_config("vpn");
    Ok(Json(json!({
        "preferred_vpn": c.preferred_vpn,
        "auto_connect_on_boot": c.auto_connect_on_boot,
        "interval_s": c.interval_s,
        "idle_interval_s": c.idle_interval_s,
    })))
}

async fn h_settings_put(State(ctx): State<Ctx>, Json(b): Json<VpnSettingsUpdate>) -> ApiResult<Json<Value>> {
    let mut c: VpnConfig = ctx.module_config("vpn");
    if b.clear_preferred {
        c.preferred_vpn = None;
    } else if let Some(p) = b.preferred_vpn {
        c.preferred_vpn = Some(p.trim().to_string()).filter(|s| !s.is_empty());
    }
    if let Some(auto) = b.auto_connect_on_boot {
        c.auto_connect_on_boot = auto;
    }
    ctx.save_module_config("vpn", &c).map_err(|e| ApiError::internal(format!("Could not save VPN settings: {e}")))?;
    let _ = refresh(&ctx).await;
    h_settings(State(ctx)).await
}

async fn h_cg_config(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    #[cfg(target_os = "macos")]
    return Ok(Json(refresh(&ctx).await?["cyberghost"].clone()));
    #[cfg(not(target_os = "macos"))]
    Ok(Json(crate::cyberghost::get_config(&ctx)?))
}

async fn h_cg_config_put(State(ctx): State<Ctx>, Json(b): Json<crate::cyberghost::CyberGhostConfigUpdate>) -> ApiResult<Json<Value>> {
    if cfg!(target_os = "macos") {
        return Err(ApiError::unsupported("Configure the native CyberGhost app on your Mac"));
    }
    let out = crate::cyberghost::update_config(&ctx, b)?;
    let _ = refresh(&ctx).await;
    Ok(Json(out))
}

async fn h_cg_test(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    #[cfg(target_os = "macos")]
    let out = platform::check_cyberghost().await?;
    #[cfg(not(target_os = "macos"))]
    let out = crate::cyberghost::test_connection(&ctx).await?;
    let _ = refresh(&ctx).await;
    Ok(Json(out))
}

fn arg_name(a: &Value) -> Option<String> {
    a["name"].as_str().filter(|s| !s.is_empty()).map(String::from)
}

pub fn start(ctx: &Ctx) {
    vpn_tools::start(ctx);
    revert::start(ctx);
    let c: VpnConfig = ctx.module_config("vpn");
    if !c.enabled {
        ctx.set_cap("vpn", false);
        return;
    }
    // optimistic until the first probe says otherwise
    ctx.set_cap("vpn", cfg!(any(windows, target_os = "linux", target_os = "macos")));
    let a = ctx.actions();
    a.register(spec("vpn.connect", "Connect the VPN").args(json!({"name": "profile name (default IPVanish)"})), |ctx, a: Value| async move {
        vpn_tools::note_request("agent");
        connect(&ctx, arg_name(&a)).await
    });
    a.register(spec("vpn.disconnect", "Disconnect the VPN").args(json!({"name": "profile name (default: the connected one)"})), |ctx, a: Value| async move {
        vpn_tools::note_request("agent");
        disconnect(&ctx, arg_name(&a)).await
    });
    a.register(spec("vpn.refresh", "Refresh VPN status"), |ctx, _| async move { refresh(&ctx).await });
    #[cfg(windows)]
    a.register(spec("vpn.cyberghost.prepare_mining", "Connect CyberGhost and verify WSL networking").danger(), |ctx, _| async move {
        tokio::spawn(async move {
            let name = Some(crate::cyberghost::NAME.into());
            let result = connect(&ctx, name.clone()).await?;
            if let Err(error) = crate::cyberghost::verify_wsl(&ctx).await {
                if result["already_connected"] == false {
                    let _ = disconnect(&ctx, name).await;
                }
                return Err(error);
            }
            Ok(result)
        })
        .await
        .map_err(ApiError::internal)?
    });
    let ctx = ctx.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(4)).await;
        let mut boot_done = false;
        let mut failures = 0u32;
        loop {
            match refresh(&ctx).await {
                Ok(v) => {
                    failures = 0;
                    let any = v["cyberghost"].is_object() || v["ipvanish"]["installed"].as_bool().unwrap_or(false) || v["profiles"].as_array().is_some_and(|p| !p.is_empty());
                    ctx.set_cap("vpn", any);
                    if !boot_done {
                        boot_done = true;
                        let cfg: VpnConfig = ctx.module_config("vpn");
                        if any && cfg.auto_connect_on_boot && v["connected"].as_bool() != Some(true) {
                            let c2 = ctx.clone();
                            tokio::spawn(async move {
                                if let Err(e) = connect(&c2, cfg.preferred_vpn).await {
                                    tracing::warn!("vpn auto-connect on startup failed: {e}");
                                }
                            });
                        }
                    }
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

    #[test]
    fn ipvanish_enrich() {
        let cat = vec![City { country_code: "US".into(), country: "United States".into(), code: "chi".into(), name: "Chicago".into(), servers: vec![] },
                       City { country_code: "NL".into(), country: "Netherlands".into(), code: "ams".into(), name: "Amsterdam".into(), servers: vec![] }];
        let s = Settings { kill_switch: Some(false), dns_protection: Some(true), ipv6_protection: Some(true),
                           selected: Some(("NL".into(), "ams".into())), last: Some(("US".into(), "chi".into())), protocol: Some("openvpn_tcp".into()) };
        let raw = json!({"ipvanish": {"installed": true, "connected": true, "protocol": "openvpn", "country": "United States", "country_code": "US"},
                         "profiles": [], "traffic": {"rx_bytes": 10, "tx_bytes": 2}});
        let v = shape(raw.clone(), Some(&s), Some(&cat));
        assert_eq!(v["ipvanish"]["city"], "Chicago");
        assert_eq!(v["ipvanish"]["protocol"], "openvpn_tcp");
        assert_eq!(v["ipvanish"]["kill_switch"], false);
        assert_eq!(v["traffic"]["rx_bytes"], 10);
        let mut off = raw;
        off["ipvanish"]["connected"] = json!(false);
        off["ipvanish"]["protocol"] = Value::Null;
        let v = shape(off, Some(&s), Some(&cat));
        assert_eq!((v["ipvanish"]["city"].as_str(), v["ipvanish"]["country"].as_str()), (Some("Amsterdam"), Some("Netherlands")));
        assert_eq!(v["ipvanish"]["protocol"], "openvpn_tcp");
        let none = shape(json!({"ipvanish": {"installed": false, "connected": false}, "profiles": []}), None, None);
        assert!(none["ipvanish"].get("city").is_none());
        assert!(none["traffic"].is_null());
    }
}
