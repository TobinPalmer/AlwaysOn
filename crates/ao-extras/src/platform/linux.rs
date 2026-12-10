//! Linux: NetworkManager VPN connections via `nmcli`, Bluetooth via `bluetoothctl`. No AirPods helper.
use super::BtNode;
use ao_core::{cmd, ApiError};
use serde_json::{json, Value};
use std::time::Duration;

const T: Duration = Duration::from_secs(20);

pub async fn vpn_status() -> Result<Value, ApiError> {
    if !cmd::which("nmcli") {
        return Err(ApiError::unsupported("nmcli not available"));
    }
    let out = cmd::run("nmcli", &["-t", "-f", "NAME,TYPE,STATE", "connection", "show"], T).await;
    if !out.ok() {
        return Err(ApiError::internal(out.stderr.trim().to_string()));
    }
    let profiles: Vec<Value> = out
        .stdout
        .lines()
        .filter_map(|l| {
            let p: Vec<&str> = l.split(':').collect();
            (p.len() >= 3 && (p[1] == "vpn" || p[1] == "wireguard")).then(|| {
                json!({"name": p[0], "tunnel": p[1], "server": null, "status": if p[2] == "activated" { "Connected" } else { "Disconnected" }})
            })
        })
        .collect();
    Ok(json!({"ipvanish": {"installed": false, "connected": false}, "profiles": profiles}))
}

pub async fn vpn_connect(name: Option<&str>) -> Result<Value, ApiError> {
    let name = name.ok_or_else(|| ApiError::bad("name is required"))?;
    nm(&["connection", "up", "id", name]).await
}

pub async fn vpn_disconnect(name: Option<&str>) -> Result<Value, ApiError> {
    let name = name.ok_or_else(|| ApiError::bad("name is required"))?;
    nm(&["connection", "down", "id", name]).await
}

pub async fn vpn_open_app() -> Result<Value, ApiError> {
    Err(ApiError::unsupported("IPVanish app control is Windows-only"))
}

async fn nm(args: &[&str]) -> Result<Value, ApiError> {
    let out = cmd::run("nmcli", args, Duration::from_secs(60)).await;
    if out.ok() {
        Ok(json!({"ok": true, "message": out.stdout.trim()}))
    } else {
        Err(ApiError::Conflict(out.stderr.trim().to_string()))
    }
}

pub async fn bt_nodes() -> Result<Vec<BtNode>, ApiError> {
    if !cmd::which("bluetoothctl") {
        return Err(ApiError::unsupported("bluetoothctl not available"));
    }
    let out = cmd::run("bluetoothctl", &["devices", "Paired"], T).await;
    let mut nodes = vec![];
    for l in out.stdout.lines() {
        let mut it = l.splitn(3, ' ');
        if it.next() != Some("Device") {
            continue;
        }
        let (Some(mac), name) = (it.next(), it.next().unwrap_or_default()) else { continue };
        let info = cmd::run("bluetoothctl", &["info", mac], T).await.stdout;
        let connected = info.lines().any(|l| l.trim() == "Connected: yes");
        let battery = info
            .lines()
            .find_map(|l| l.trim().strip_prefix("Battery Percentage:"))
            .and_then(|s| s.split('(').nth(1))
            .and_then(|s| s.trim_end_matches(')').trim().parse::<f64>().ok());
        nodes.push(BtNode { id: mac.to_string(), name: name.to_string(), connected: Some(connected), battery, present: true, last_connected_ms: None });
    }
    Ok(nodes)
}

/// Whether connect/disconnect works on this machine.
pub fn bt_can_connect() -> bool {
    cmd::which("bluetoothctl")
}

/// Connect (`on`) or disconnect a paired device by address via BlueZ.
pub async fn bt_connect(address: &str, on: bool) -> Result<(), ApiError> {
    if !bt_can_connect() {
        return Err(ApiError::unsupported("bluetoothctl not available"));
    }
    let out = cmd::run("bluetoothctl", &[if on { "connect" } else { "disconnect" }, address], T).await;
    let text = format!("{}\n{}", out.stdout, out.stderr);
    if out.ok() && !text.contains("Failed") && !text.contains("not available") {
        return Ok(());
    }
    let reason = text.lines().map(str::trim).find(|l| l.contains("Failed") || l.contains("not available")).unwrap_or("no response").to_string();
    Err(ApiError::Conflict(format!("Bluetooth {} failed: {reason}", if on { "connect" } else { "disconnect" })))
}

pub fn airpods_status() -> Option<Value> {
    None
}

pub fn airpods_helper_default() -> Option<std::path::PathBuf> {
    None
}

pub async fn ensure_airpods_helper(_exe: &std::path::Path) {}

/// A running game: a process from the user's list or one started from a Steam library (`/proc`).
pub async fn game_running(patterns: &[String]) -> Option<String> {
    let patterns = patterns.to_vec();
    tokio::task::spawn_blocking(move || {
        for e in std::fs::read_dir("/proc").ok()?.flatten() {
            if !e.file_name().to_string_lossy().bytes().all(|b| b.is_ascii_digit()) {
                continue;
            }
            let comm = std::fs::read_to_string(e.path().join("comm")).unwrap_or_default();
            let exe = std::fs::read_link(e.path().join("exe")).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
            if super::is_game_process(comm.trim(), &exe, &patterns) {
                return Some(super::game_label(comm.trim()));
            }
        }
        None
    })
    .await
    .ok()
    .flatten()
}

/// No IPVanish desktop app data on Linux.
pub fn ipvanish_dir() -> Option<std::path::PathBuf> {
    None
}

/// Raw output of three ICMP echo probes (parsed by `super::parse_ping`).
pub async fn ping_raw(host: &str) -> String {
    cmd::run("ping", &["-n", "-c", "3", "-W", "1", "-i", "0.3", host], std::time::Duration::from_secs(10)).await.stdout
}
