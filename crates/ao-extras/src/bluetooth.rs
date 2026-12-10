//! Bluetooth devices (topic `bluetooth`) and AirPods battery (topic `airpods`, via the Zebar helper).
use crate::platform;
use ao_core::actions::spec;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use parking_lot::Mutex;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct BluetoothConfig {
    pub enabled: bool,
    /// Device list refresh while watched (s).
    pub interval_s: u64,
    /// AirPods refresh while watched (s).
    pub airpods_interval_s: u64,
    /// Launch the Zebar AirPods helper if it is not running.
    pub start_airpods_helper: bool,
    /// Override the helper path (default: Zebar config `airpods-helper\publish\AirPodsStatus.exe`).
    pub airpods_helper: Option<String>,
    /// Timeline warning when a device battery drops below this (percent, 0 = off).
    pub low_battery_pct: f64,
}

impl Default for BluetoothConfig {
    fn default() -> Self {
        Self { enabled: true, interval_s: 60, airpods_interval_s: 10, start_airpods_helper: true, airpods_helper: None, low_battery_pct: 15.0 }
    }
}

fn helper_path(c: &BluetoothConfig) -> Option<PathBuf> {
    c.airpods_helper.as_ref().map(PathBuf::from).filter(|p| p.is_file()).or_else(platform::airpods_helper_default)
}

/// Normalize the helper snapshot: `{connected, name?, left?, right?, case?, min_percent?}`.
pub fn shape_airpods(s: &Value) -> Value {
    let mut v = s.clone();
    if !v.is_object() {
        v = json!({"connected": false});
    }
    let pcts: Vec<f64> = ["left", "right"].iter().filter_map(|k| s[*k]["percent"].as_f64()).collect();
    if let Some(m) = pcts.iter().cloned().reduce(f64::min) {
        v["min_percent"] = json!(m);
    }
    v
}

/// address → last time the agent saw the device connected (persisted in `bluetooth/seen.json`).
static SEEN: Mutex<Option<BTreeMap<String, i64>>> = Mutex::new(None);

/// Merge the agent's own "last seen connected" memory into `last_connected_ms` (connected = now).
/// Returns true when the memory changed enough to be worth saving (new device or > 10 min newer).
pub fn apply_seen(devices: &mut [Value], seen: &mut BTreeMap<String, i64>, now: i64) -> bool {
    let mut dirty = false;
    for d in devices.iter_mut() {
        let Some(addr) = d["address"].as_str().map(str::to_string) else { continue };
        if d["connected"].as_bool() == Some(true) {
            let prev = seen.insert(addr.clone(), now);
            dirty |= prev.is_none_or(|p| now - p > 600_000);
        }
        let best = d["last_connected_ms"].as_i64().max(seen.get(&addr).copied());
        d["last_connected_ms"] = json!(best);
    }
    dirty
}

fn merge_seen(ctx: &Ctx, devices: &mut [Value]) {
    let path = ctx.paths().sub("bluetooth").join("seen.json");
    let mut g = SEEN.lock();
    let seen = g.get_or_insert_with(|| std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default());
    if apply_seen(devices, seen, now_ms()) {
        if let Ok(s) = serde_json::to_string(&*seen) {
            let _ = std::fs::write(&path, s);
        }
    }
}

pub async fn refresh_devices(ctx: &Ctx) -> ApiResult<Value> {
    let nodes = platform::bt_nodes().await?;
    let mut devices = platform::group_nodes(&nodes);
    merge_seen(ctx, &mut devices);
    let airpods = ctx.hub().latest("airpods").map(|a| (*a).clone());
    let v = json!({"devices": devices, "airpods": airpods, "updated_ms": now_ms()});
    low_battery(ctx, &devices);
    ctx.hub().publish("bluetooth", &v);
    Ok(v)
}

fn low_battery(ctx: &Ctx, devices: &[Value]) {
    use std::collections::HashSet;
    use std::sync::OnceLock;
    static WARNED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let th = ctx.module_config::<BluetoothConfig>("bluetooth").low_battery_pct;
    if th <= 0.0 {
        return;
    }
    let mut w = WARNED.get_or_init(Default::default).lock();
    for d in devices {
        let (Some(b), Some(addr)) = (d["battery"].as_f64(), d["address"].as_str()) else { continue };
        if b <= th && d["connected"].as_bool() == Some(true) {
            if w.insert(addr.to_string()) {
                let t = format!("{} battery low ({b:.0}%)", d["name"].as_str().unwrap_or("Bluetooth device"));
                ctx.timeline().warn("bluetooth", t.clone());
                ctx.hub().emit("alert", json!({"level": "warning", "title": t, "body": "", "source": "bluetooth"}));
            }
        } else if b > th + 10.0 {
            w.remove(addr);
        }
    }
}

fn refresh_airpods(ctx: &Ctx) -> Option<Value> {
    let s = platform::airpods_status()?;
    let v = shape_airpods(&s);
    let changed = ctx.hub().latest("airpods").map(|p| *p != v).unwrap_or(true);
    if changed {
        if let Some(p) = ctx.hub().latest("airpods") {
            if p["connected"] != v["connected"] && v["connected"].as_bool() == Some(true) {
                ctx.timeline().info("bluetooth", format!("{} connected", v["name"].as_str().unwrap_or("AirPods")));
            }
        }
        ctx.hub().publish("airpods", &v);
    }
    Some(v)
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/bluetooth", get(h_get))
        .route("/bluetooth/refresh", post(h_refresh))
        .route("/bluetooth/connect", post(h_connect))
        .route("/bluetooth/disconnect", post(h_disconnect))
        .route("/airpods", get(h_airpods))
}

async fn h_get(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    if let Some(v) = ctx.hub().latest("bluetooth") {
        return Ok(Json((*v).clone()));
    }
    Ok(Json(refresh_devices(&ctx).await?))
}
async fn h_refresh(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    refresh_airpods(&ctx);
    Ok(Json(refresh_devices(&ctx).await?))
}
#[derive(serde::Deserialize)]
struct AddrBody {
    address: String,
}

/// Connect or disconnect a paired device, then refresh the list → `{ok, device}`.
pub async fn connect(ctx: &Ctx, address: &str, on: bool) -> ApiResult<Value> {
    let addr = address.trim().to_uppercase();
    let list = match ctx.hub().latest("bluetooth") {
        Some(v) => (*v).clone(),
        None => refresh_devices(ctx).await?,
    };
    let find = |v: &Value| v["devices"].as_array().and_then(|a| a.iter().find(|d| d["address"].as_str() == Some(addr.as_str())).cloned());
    let Some(dev) = find(&list) else { return Err(ApiError::NotFound("Device not found".into())) };
    platform::bt_connect(&addr, on).await?;
    let name = dev["name"].as_str().unwrap_or("Bluetooth device").to_string();
    ctx.timeline().info("bluetooth", format!("{name} {}", if on { "connected" } else { "disconnected" }));
    refresh_airpods(ctx);
    let fresh = refresh_devices(ctx).await.unwrap_or(list);
    let mut device = find(&fresh).unwrap_or(dev);
    // BlueZ can lag a moment behind the command's success; report the requested state.
    device["connected"] = json!(on);
    Ok(json!({"ok": true, "device": device}))
}

async fn h_connect(State(ctx): State<Ctx>, Json(b): Json<AddrBody>) -> ApiResult<Json<Value>> {
    Ok(Json(connect(&ctx, &b.address, true).await?))
}
async fn h_disconnect(State(ctx): State<Ctx>, Json(b): Json<AddrBody>) -> ApiResult<Json<Value>> {
    Ok(Json(connect(&ctx, &b.address, false).await?))
}

async fn h_airpods(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    refresh_airpods(&ctx).map(Json).ok_or_else(|| ApiError::unsupported("AirPods helper not available"))
}

pub fn start(ctx: &Ctx) {
    let c: BluetoothConfig = ctx.module_config("bluetooth");
    let supported = c.enabled && cfg!(any(windows, target_os = "linux", target_os = "macos"));
    ctx.set_cap("bluetooth", supported);
    ctx.set_cap("bluetooth_connect", supported && platform::bt_can_connect());
    let helper = helper_path(&c);
    ctx.set_cap("airpods", c.enabled && (helper.is_some() || platform::airpods_status().is_some()));
    if !supported {
        return;
    }
    if platform::bt_can_connect() {
        ctx.actions().register(
            spec("bluetooth.connect", "Connect or disconnect a paired Bluetooth device").args(json!({"address": "device address from the bluetooth topic", "name": "or part of the device name", "connected": "bool (default true)"})),
            |ctx, a: Value| async move {
                let on = a["connected"].as_bool().unwrap_or(true);
                let addr = match a["address"].as_str() {
                    Some(x) => x.to_string(),
                    None => {
                        let q = a["name"].as_str().ok_or_else(|| ApiError::bad("address or name required"))?.to_lowercase();
                        let list = match ctx.hub().latest("bluetooth") {
                            Some(v) => (*v).clone(),
                            None => refresh_devices(&ctx).await?,
                        };
                        list["devices"]
                            .as_array()
                            .and_then(|d| d.iter().find(|d| d["name"].as_str().is_some_and(|n| n.to_lowercase().contains(&q))))
                            .and_then(|d| d["address"].as_str().map(String::from))
                            .ok_or_else(|| ApiError::NotFound("Device not found".into()))?
                    }
                };
                connect(&ctx, &addr, on).await
            },
        );
    }
    ctx.actions().register(spec("bluetooth.refresh", "Refresh Bluetooth devices and AirPods battery"), |ctx, _| async move {
        refresh_airpods(&ctx);
        refresh_devices(&ctx).await
    });

    // device list loop
    let c2 = ctx.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(6)).await;
        loop {
            match refresh_devices(&c2).await {
                Err(ApiError::Unsupported(_)) => {
                    c2.set_cap("bluetooth", false);
                    return;
                }
                Err(e) => tracing::debug!("bluetooth: {e}"),
                Ok(_) => {}
            }
            let c: BluetoothConfig = c2.module_config("bluetooth");
            let secs = if c2.hub().receiver_count() > 0 { c.interval_s.max(15) } else { 600 };
            tokio::time::sleep(Duration::from_secs(secs)).await;
        }
    });

    // macOS: no helper; the OS reports AirPods batteries through system_profiler.
    #[cfg(target_os = "macos")]
    if c.enabled && platform::airpods_status().is_some() {
        let ctx = ctx.clone();
        tokio::spawn(async move {
            loop {
                let c: BluetoothConfig = ctx.module_config("bluetooth");
                let watched = ctx.hub().receiver_count() > 0;
                platform::airpods_poll().await;
                refresh_airpods(&ctx);
                let secs = if watched { c.airpods_interval_s.max(5) } else { 60 };
                tokio::time::sleep(Duration::from_secs(secs)).await;
            }
        });
    }

    // AirPods loop (cheap file read)
    if let Some(helper) = helper {
        let ctx = ctx.clone();
        tokio::spawn(async move {
            let mut last_helper_check = Instant::now() - Duration::from_secs(3600);
            loop {
                let c: BluetoothConfig = ctx.module_config("bluetooth");
                let watched = ctx.hub().receiver_count() > 0;
                if c.start_airpods_helper && last_helper_check.elapsed() > Duration::from_secs(120) {
                    last_helper_check = Instant::now();
                    platform::ensure_airpods_helper(&helper).await;
                }
                refresh_airpods(&ctx);
                let secs = if watched { c.airpods_interval_s.max(3) } else { 60 };
                tokio::time::sleep(Duration::from_secs(secs)).await;
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seen_memory() {
        let mut devs = vec![
            json!({"address": "A", "connected": true, "last_connected_ms": 5}),
            json!({"address": "B", "connected": false, "last_connected_ms": null}),
            json!({"address": "C", "connected": false, "last_connected_ms": 7}),
        ];
        let mut seen = BTreeMap::from([("B".to_string(), 50), ("C".to_string(), 3)]);
        assert!(apply_seen(&mut devs, &mut seen, 1_000_000));
        assert_eq!(devs[0]["last_connected_ms"], 1_000_000);
        assert_eq!(devs[1]["last_connected_ms"], 50);
        assert_eq!(devs[2]["last_connected_ms"], 7);
        assert!(!apply_seen(&mut devs, &mut seen, 1_000_100));
    }
}
