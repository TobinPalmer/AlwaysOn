//! LAN watcher: a timeline entry when a device shows up on the local network for the first time
//! (so the Timeline can offer "Add as Wake-on-LAN target" / "Block this device"), and blocking a
//! LAN device with a firewall rule (`network.block_device`).
use std::collections::HashMap;
use std::net::IpAddr;
use std::path::PathBuf;
use std::time::Duration;

use ao_core::timeline::Level;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::network::{fmt_mac, hostname_for, mac_vendor, parse_mac};
use crate::platform::{self, ArpEntry};
use crate::util::{args, load_json, save_json};

const SCAN_EVERY: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct Known {
    ip: String,
    first_ms: i64,
    last_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Blocked {
    pub ip: String,
    pub mac: Option<String>,
    pub name: Option<String>,
    pub since_ms: i64,
}

/// MAC → last seen; `None` until loaded.
static KNOWN: Lazy<Mutex<Option<HashMap<String, Known>>>> = Lazy::new(|| Mutex::new(None));
static BLOCKED: Lazy<Mutex<Vec<Blocked>>> = Lazy::new(|| Mutex::new(Vec::new()));

fn known_path(ctx: &Ctx) -> PathBuf {
    ctx.paths().sub("system").join("lan-known.json")
}

fn blocked_path(ctx: &Ctx) -> PathBuf {
    ctx.paths().sub("system").join("blocked-devices.json")
}

/// Pure: which ARP entries are new (by MAC), skipping static entries. Updates `known` in place.
/// With `seed` (first run ever) everything is recorded silently.
fn diff_new(known: &mut HashMap<String, Known>, arp: &[ArpEntry], now: i64, seed: bool) -> Vec<ArpEntry> {
    let mut fresh = Vec::new();
    for e in arp {
        if e.kind == "static" || e.kind == "permanent" {
            continue;
        }
        let Some(m) = parse_mac(&e.mac) else { continue };
        if m == [0; 6] || m == [0xff; 6] || m[0] & 0x01 != 0 {
            continue;
        }
        let mac = fmt_mac(&m);
        match known.get_mut(&mac) {
            Some(k) => {
                k.ip = e.ip.clone();
                k.last_ms = now;
            }
            None => {
                known.insert(mac.clone(), Known { ip: e.ip.clone(), first_ms: now, last_ms: now });
                if !seed && !fresh.iter().any(|f: &ArpEntry| f.mac == mac) {
                    fresh.push(ArpEntry { mac, ..e.clone() });
                }
            }
        }
    }
    // Forget devices not seen for 90 days so a returning one is announced again.
    known.retain(|_, k| now - k.last_ms < 90 * 86_400_000);
    fresh
}

async fn scan(ctx: &Ctx) {
    let arp = platform::arp_table().await;
    if arp.is_empty() {
        return;
    }
    let path = known_path(ctx);
    let (fresh, snapshot) = {
        let mut g = KNOWN.lock();
        let seed = g.is_none() && !path.exists();
        let known = g.get_or_insert_with(|| load_json(&path).unwrap_or_default());
        let fresh = diff_new(known, &arp, now_ms(), seed);
        (fresh, known.clone())
    };
    save_json(&path, &snapshot);
    for e in fresh {
        let ip: Option<IpAddr> = e.ip.parse().ok();
        let name = match ip {
            Some(ip) => hostname_for(ip, Duration::from_secs(3)).await,
            None => None,
        };
        let vendor = mac_vendor(&e.mac);
        let title = match (&name, vendor) {
            (Some(n), Some(v)) => format!("New device: {n} ({v})"),
            (Some(n), None) => format!("New device: {n}"),
            (None, Some(v)) => format!("New device: {v} device"),
            (None, None) => "New device: Unknown device".to_string(),
        };
        ctx.timeline().push("network", Level::Info, title, Some(format!("{} · {}", e.ip, e.mac.to_ascii_uppercase())));
    }
    reapply_blocks(ctx, &arp).await;
}

/// A blocked device that moved to a new IP (DHCP) gets its rule moved too.
async fn reapply_blocks(ctx: &Ctx, arp: &[ArpEntry]) {
    let moves: Vec<(usize, String, String)> = {
        let b = BLOCKED.lock();
        b.iter()
            .enumerate()
            .filter_map(|(i, d)| {
                let mac = d.mac.as_deref()?;
                let now_ip = arp.iter().find(|e| e.mac.eq_ignore_ascii_case(mac))?.ip.clone();
                (now_ip != d.ip).then(|| (i, d.ip.clone(), now_ip))
            })
            .collect()
    };
    if moves.is_empty() {
        return;
    }
    for (i, old, new) in moves {
        let (Ok(o), Ok(n)) = (old.parse::<IpAddr>(), new.parse::<IpAddr>()) else { continue };
        if platform::net_block_ip(n, true).await.is_ok() {
            let _ = platform::net_block_ip(o, false).await;
            if let Some(d) = BLOCKED.lock().get_mut(i) {
                d.ip = new;
            }
        }
    }
    let list = BLOCKED.lock().clone();
    save_json(&blocked_path(ctx), &list);
}

#[derive(Deserialize)]
struct BlockBody {
    mac: Option<String>,
    ip: Option<String>,
    name: Option<String>,
}

/// Resolve `{mac?, ip?}` to (ip, normalized mac).
async fn resolve(mac: Option<&str>, ip: Option<&str>) -> Result<(IpAddr, Option<String>), ApiError> {
    let mac = match mac.filter(|m| !m.trim().is_empty()) {
        Some(m) => Some(fmt_mac(&parse_mac(m).ok_or_else(|| ApiError::bad("invalid MAC address"))?)),
        None => None,
    };
    let ip = match ip.filter(|s| !s.trim().is_empty()) {
        Some(s) => Some(s.trim().parse::<IpAddr>().map_err(|_| ApiError::bad("invalid IP address"))?),
        None => None,
    };
    let arp = platform::arp_table().await;
    let ip = match (ip, &mac) {
        (Some(ip), _) => ip,
        (None, Some(m)) => arp
            .iter()
            .find(|e| e.mac.eq_ignore_ascii_case(m))
            .and_then(|e| e.ip.parse().ok())
            .ok_or_else(|| ApiError::NotFound("that device isn't on the network right now".into()))?,
        (None, None) => return Err(ApiError::bad("mac or ip is required")),
    };
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return Err(ApiError::bad("that address can't be blocked"));
    }
    let mac = mac.or_else(|| arp.iter().find(|e| e.ip == ip.to_string()).map(|e| e.mac.clone()));
    Ok((ip, mac))
}

fn blocked_json() -> Value {
    json!({ "devices": *BLOCKED.lock() })
}

async fn block(ctx: &Ctx, b: BlockBody) -> Result<Value, ApiError> {
    let (ip, mac) = resolve(b.mac.as_deref(), b.ip.as_deref()).await?;
    platform::net_block_ip(ip, true).await?;
    let name = b.name.filter(|n| !n.trim().is_empty());
    {
        let mut list = BLOCKED.lock();
        list.retain(|d| d.ip != ip.to_string() && (mac.is_none() || d.mac != mac));
        list.push(Blocked { ip: ip.to_string(), mac: mac.clone(), name: name.clone(), since_ms: now_ms() });
        save_json(&blocked_path(ctx), &*list);
    }
    ctx.timeline().push(
        "network",
        Level::Warning,
        format!("Blocked {}", name.as_deref().unwrap_or(&ip.to_string())),
        Some(format!("{ip}{} · undo it in Network", mac.map(|m| format!(" · {}", m.to_ascii_uppercase())).unwrap_or_default())),
    );
    let mut v = blocked_json();
    v["ok"] = json!(true);
    Ok(v)
}

async fn unblock(ctx: &Ctx, b: BlockBody) -> Result<Value, ApiError> {
    let mac = b.mac.as_deref().and_then(parse_mac).map(|m| fmt_mac(&m));
    let ip = b.ip.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    if mac.is_none() && ip.is_none() {
        return Err(ApiError::bad("mac or ip is required"));
    }
    let hit: Vec<Blocked> = BLOCKED
        .lock()
        .iter()
        .filter(|d| ip.as_ref().map(|i| *i == d.ip).unwrap_or(false) || (mac.is_some() && d.mac == mac))
        .cloned()
        .collect();
    // Also allow removing a rule we don't know about (e.g. state file lost).
    let ips: Vec<String> = if hit.is_empty() { ip.into_iter().collect() } else { hit.iter().map(|d| d.ip.clone()).collect() };
    if ips.is_empty() {
        return Err(ApiError::NotFound("that device isn't blocked".into()));
    }
    for i in &ips {
        if let Ok(a) = i.parse::<IpAddr>() {
            platform::net_block_ip(a, false).await?;
        }
    }
    {
        let mut list = BLOCKED.lock();
        list.retain(|d| !ips.contains(&d.ip));
        save_json(&blocked_path(ctx), &*list);
    }
    let who = hit.first().and_then(|d| d.name.clone()).unwrap_or_else(|| ips.join(", "));
    ctx.timeline().info("network", format!("Unblocked {who}"));
    let mut v = blocked_json();
    v["ok"] = json!(true);
    Ok(v)
}

async fn get_blocked() -> Json<Value> {
    Json(blocked_json())
}

async fn post_block(State(ctx): State<Ctx>, Json(b): Json<BlockBody>) -> ApiResult<Json<Value>> {
    Ok(Json(block(&ctx, b).await?))
}

async fn post_unblock(State(ctx): State<Ctx>, Json(b): Json<BlockBody>) -> ApiResult<Json<Value>> {
    Ok(Json(unblock(&ctx, b).await?))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/network/blocked", get(get_blocked))
        .route("/network/block", post(post_block))
        .route("/network/unblock", post(post_unblock))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("network_block_device", cfg!(windows));
    *BLOCKED.lock() = load_json(&blocked_path(ctx)).unwrap_or_default();
    let a = ctx.actions();
    a.register(
        ao_core::actions::spec("network.block_device", "Block a device on the local network from reaching this PC (firewall rule)")
            .args(json!({ "mac": "string (optional)", "ip": "string (optional; one of mac/ip)", "name": "string (optional, for display)" })),
        |ctx, v| async move { block(&ctx, args(v)?).await },
    );
    a.register(
        ao_core::actions::spec("network.unblock_device", "Unblock a LAN device blocked with network.block_device")
            .args(json!({ "mac": "string (optional)", "ip": "string (optional; one of mac/ip)" })),
        |ctx, v| async move { unblock(&ctx, args(v)?).await },
    );
    let c = ctx.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(45)).await;
        loop {
            scan(&c).await;
            tokio::time::sleep(SCAN_EVERY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(ip: &str, mac: &str, kind: &str) -> ArpEntry {
        ArpEntry { ip: ip.into(), mac: mac.into(), kind: kind.into(), iface: None }
    }

    #[test]
    fn new_devices() {
        let mut k = HashMap::new();
        let arp = vec![e("192.168.1.1", "aa-bb-cc-00-00-01", "dynamic"), e("192.168.1.255", "ff-ff-ff-ff-ff-ff", "static")];
        assert!(diff_new(&mut k, &arp, 1000, true).is_empty());
        assert_eq!(k.len(), 1);
        let arp2 = vec![
            e("192.168.1.1", "aa-bb-cc-00-00-01", "dynamic"),
            e("192.168.1.7", "AA:BB:CC:00:00:02", "dynamic"),
            e("192.168.1.8", "AA:BB:CC:00:00:02", "dynamic"),
            e("224.0.0.22", "01-00-5e-00-00-16", "static"),
            e("192.168.1.9", "01:00:5e:00:00:fb", "dynamic"),
        ];
        let fresh = diff_new(&mut k, &arp2, 2000, false);
        assert_eq!(fresh.len(), 1);
        assert_eq!(fresh[0].ip, "192.168.1.7");
        assert_eq!(k.len(), 2);
        // Seen again: not new; IP updates.
        assert!(diff_new(&mut k, &[e("192.168.1.20", "aa:bb:cc:00:00:02", "dynamic")], 3000, false).is_empty());
        assert_eq!(k[&fmt_mac(&parse_mac("aa:bb:cc:00:00:02").unwrap())].ip, "192.168.1.20");
        // Forgotten after 90 days.
        diff_new(&mut k, &[], 3000 + 91 * 86_400_000, false);
        assert!(k.is_empty());
    }
}
