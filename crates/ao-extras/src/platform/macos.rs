//! macOS: VPN services from `scutil --nc` (IKEv2 / IPSec / L2TP and VPN-app network extensions such as
//! WireGuard), Bluetooth devices and AirPods battery from `system_profiler SPBluetoothDataType -json`,
//! connect/disconnect through `blueutil` when it is installed (there is no CLI for it in macOS itself).
use super::BtNode;
use ao_core::{cmd, ApiError};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const T: Duration = Duration::from_secs(20);

// ------------------------------------------------------------------------------------------- VPN

/// One `scutil --nc list` service.
#[derive(Debug, Clone, PartialEq)]
pub struct NcService {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub status: String,
}

/// Parse `scutil --nc list`, keeping VPN services only (not PPP modems / PPPoE / Bluetooth PAN).
///
/// `* (Connected)  1A2B-… VPN (com.wireguard.macos) "Home"  [VPN:com.wireguard.macos]`
pub fn parse_nc_list(text: &str) -> Vec<NcService> {
    let mut out = Vec::new();
    for l in text.lines() {
        let Some(open) = l.find('(') else { continue };
        let Some(close) = l[open..].find(')').map(|i| open + i) else { continue };
        if !l[..open].trim().is_empty() && l[..open].trim() != "*" {
            continue;
        }
        let status = l[open + 1..close].trim().to_string();
        let rest = l[close + 1..].trim();
        let Some(id) = rest.split_whitespace().next() else { continue };
        let (Some(q1), Some(q2)) = (rest.find('"'), rest.rfind('"')) else { continue };
        if q2 <= q1 {
            continue;
        }
        let name = rest[q1 + 1..q2].to_string();
        let kind = rest[q2 + 1..].trim().trim_start_matches('[').trim_end_matches(']').to_string();
        let vpn = kind.starts_with("VPN") || kind.starts_with("IPSec") || kind == "PPP:L2TP" || kind == "PPP:PPTP";
        if vpn && !name.is_empty() {
            out.push(NcService { id: id.to_string(), name, kind, status });
        }
    }
    out
}

fn tunnel(kind: &str) -> String {
    match kind {
        "IPSec" => "IPSec".into(),
        "PPP:L2TP" => "L2TP".into(),
        "PPP:PPTP" => "PPTP".into(),
        k if k.starts_with("VPN:") => k.trim_start_matches("VPN:").rsplit('.').next().unwrap_or("VPN").to_string(),
        _ => "VPN".into(),
    }
}

async fn nc_services() -> Result<Vec<NcService>, ApiError> {
    let out = cmd::run("/usr/sbin/scutil", &["--nc", "list"], T).await;
    if !out.ok() {
        return Err(ApiError::internal(format!("scutil --nc list failed: {}", out.stderr.trim())));
    }
    Ok(parse_nc_list(&out.stdout))
}


const CG_APP: &str = "/Applications/CyberGhost VPN.app";
fn cyberghost(s: &NcService) -> bool {
    s.kind.to_lowercase().contains("cyberghost") || s.name.to_lowercase().starts_with("cyberghost")
}

fn tailscale(s: &NcService) -> bool {
    s.kind.to_lowercase().contains("tailscale") || s.name.eq_ignore_ascii_case("tailscale")
}

async fn cg_control(verb: &str) -> Result<String, ApiError> {
    let script = include_str!("cyberghost.applescript");
    let result = cmd::run("/usr/bin/osascript", &["-e", script, verb], Duration::from_secs(6)).await;
    if !result.ok() {
        return Err(ApiError::bad("Allow AlwaysOn to use Accessibility and System Events in Settings → Mac Permissions, then open CyberGhost and sign in."));
    }
    Ok(result.stdout.trim().to_string())
}

// Only read UI state after the user has explicitly requested control. Background
// refresh must never trigger a privacy prompt or launch an app.
static CG_UI: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
async fn cg_state() -> String {
    if !cmd::run("/usr/bin/pgrep", &["-x", "CyberGhost VPN"], Duration::from_secs(3))
        .await
        .ok()
    {
        return "Disconnected".into();
    }
    if CG_UI.load(std::sync::atomic::Ordering::Relaxed) {
        if let Ok(s) = cg_control("status").await {
            if matches!(s.as_str(), "Connected" | "Disconnected") {
                return s;
            }
        }
    }
    "Unknown".into()
}

pub async fn check_cyberghost() -> Result<Value, ApiError> {
    if !nc_services().await?.iter().any(cyberghost) {
        vpn_open_app().await?;
        tokio::time::sleep(Duration::from_millis(900)).await;
        let status = cg_control("status").await?;
        if !matches!(status.as_str(), "Connected" | "Disconnected") {
            return Err(ApiError::bad(
                "No connection control found. Open CyberGhost on this Mac and complete setup.",
            ));
        }
        CG_UI.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    vpn_status().await
}

async fn cg_change(verb: &str) -> Result<Value, ApiError> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _lock = LOCK
        .try_lock()
        .map_err(|_| ApiError::Conflict("CyberGhost is already switching".into()))?;
    let want = if verb == "start" { "Connected" } else { "Disconnected" };
    let services = nc_services().await?;
    if let Some(s) = services.iter().find(|s| cyberghost(s)) {
        if s.status == want {
            return Ok(json!({"ok":true,"already_connected":verb=="start"}));
        }
        let result = cmd::run("/usr/sbin/scutil", &["--nc", verb, &s.id], T).await;
        if !result.ok() || !result.stdout.trim().is_empty() {
            return Err(ApiError::bad("macOS could not change the CyberGhost VPN service"));
        }
    } else {
        vpn_open_app().await?;
        tokio::time::sleep(Duration::from_millis(900)).await;
        let result = cg_control(verb).await?;
        CG_UI.store(true, std::sync::atomic::Ordering::Relaxed);
        if result == want {
            return Ok(json!({"ok":true,"already_connected":verb=="start"}));
        }
        if result != "Requested" {
            return Err(ApiError::bad("Open CyberGhost on the Mac, sign in and complete its VPN setup. No labeled connection control was available."));
        }
    }
    for _ in 0..15 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let services = nc_services().await?;
        let state = match services.iter().find(|s| cyberghost(s)) {
            Some(s) => s.status.clone(),
            None => cg_state().await,
        };
        if state == want {
            return Ok(json!({"ok":true}));
        }
    }
    Err(ApiError::Conflict(
        "CyberGhost did not confirm the change. Check the Mac before retrying.".into(),
    ))
}

pub async fn vpn_status() -> Result<Value, ApiError> {
    let mut profiles: Vec<Value> = nc_services()
        .await?
        .into_iter()
        .filter(|s| !tailscale(s))
        .map(|s| {
            let status = match s.status.as_str() {
                "Connected" => "Connected",
                "Connecting" => "Connecting",
                "Disconnecting" => "Disconnecting",
                _ => "Disconnected",
            };
            json!({"name": if cyberghost(&s) {"CyberGhost"} else {&s.name}, "tunnel": tunnel(&s.kind), "server": null, "status": status})
        })
        .collect();
    if !profiles.iter().any(|p| p["name"] == "CyberGhost") && std::path::Path::new(CG_APP).is_dir() {
        profiles.insert(
            0,
            json!({"name":"CyberGhost","tunnel":"macOS","server":null,"status":cg_state().await}),
        );
    }
    Ok(json!({"ipvanish": {"installed": false, "connected": false}, "profiles": profiles}))
}

async fn nc(verb: &str, name: Option<&str>) -> Result<Value, ApiError> {
    if name.is_some_and(|s| s.eq_ignore_ascii_case("CyberGhost")) {
        return cg_change(verb).await;
    }
    let services: Vec<_> = nc_services().await?.into_iter().filter(|s| !tailscale(s)).collect();
    let svc = match name {
        Some(n) => services.iter().find(|s| s.name == n || s.id == n).or_else(|| {
            let q = n.to_lowercase();
            services.iter().find(|s| s.name.to_lowercase().contains(&q))
        }),
        // no name: the only configured VPN, or (for stop) the connected one
        None => services
            .iter()
            .find(|s| verb == "stop" && s.status == "Connected")
            .or(if services.len() == 1 { services.first() } else { None }),
    };
    let svc = svc.ok_or_else(|| {
        if name.is_none() {
            ApiError::bad("name is required")
        } else {
            ApiError::NotFound("VPN profile not found".into())
        }
    })?;
    let out = cmd::run("/usr/sbin/scutil", &["--nc", verb, &svc.id], Duration::from_secs(30)).await;
    let msg = format!("{}{}", out.stdout.trim(), out.stderr.trim());
    if out.ok() && !msg.contains("No service") {
        Ok(json!({"ok": true, "message": msg}))
    } else {
        Err(ApiError::Conflict(if msg.is_empty() {
            format!("scutil --nc {verb} failed")
        } else {
            msg
        }))
    }
}

pub async fn vpn_connect(name: Option<&str>) -> Result<Value, ApiError> {
    nc("start", name).await
}

pub async fn vpn_disconnect(name: Option<&str>) -> Result<Value, ApiError> {
    nc("stop", name).await
}

pub async fn vpn_open_app() -> Result<Value, ApiError> {
    let out = cmd::run("/usr/bin/open", &["-b", "com.cyberghostsrl.cyberghostmac"], T).await;
    if out.ok() {
        Ok(json!({"ok":true}))
    } else {
        Err(ApiError::unsupported("Install CyberGhost VPN on this Mac"))
    }
}

// ------------------------------------------------------------------------------------- Bluetooth

fn pct(v: &Value) -> Option<f64> {
    v.as_str()?.trim().trim_end_matches('%').trim().parse::<f64>().ok()
}

/// Every paired device in a `system_profiler SPBluetoothDataType -json` document as
/// `(name, properties, connected)`.
fn sp_devices(doc: &Value) -> Vec<(String, Value, bool)> {
    let mut out = Vec::new();
    for ctl in doc["SPBluetoothDataType"].as_array().into_iter().flatten() {
        for (key, connected) in [("device_connected", true), ("device_not_connected", false)] {
            for entry in ctl[key].as_array().into_iter().flatten() {
                for (name, props) in entry.as_object().into_iter().flatten() {
                    out.push((name.clone(), props.clone(), connected));
                }
            }
        }
    }
    out
}

/// Devices for `group_nodes`. Batteries are reported for connected devices only: macOS keeps the
/// last-known AirPods levels around after they disconnect.
pub fn parse_sp_nodes(doc: &Value) -> Vec<BtNode> {
    sp_devices(doc)
        .into_iter()
        .filter_map(|(name, p, connected)| {
            let addr = p["device_address"].as_str()?.replace('-', ":").to_uppercase();
            let battery = connected.then(|| {
                pct(&p["device_batteryLevelMain"]).or_else(|| {
                    let lr: Vec<f64> = [&p["device_batteryLevelLeft"], &p["device_batteryLevelRight"]].into_iter().filter_map(pct).collect();
                    lr.into_iter().reduce(f64::min)
                })
            });
            Some(BtNode { id: addr, name, connected: Some(connected), battery: battery.flatten(), present: true, last_connected_ms: None })
        })
        .collect()
}

fn is_airpods(name: &str, p: &Value) -> bool {
    let apple = p["device_vendorID"].as_str().is_some_and(|v| v.eq_ignore_ascii_case("0x004C"));
    name.to_lowercase().contains("airpods") || (apple && p.get("device_serialNumberLeft").is_some()) || p.get("device_batteryLevelLeft").is_some()
}

/// AirPods snapshot in the helper's shape, `None` when no AirPods are paired at all.
pub fn parse_sp_airpods(doc: &Value) -> Option<Value> {
    let pods: Vec<(String, Value, bool)> = sp_devices(doc).into_iter().filter(|(n, p, _)| is_airpods(n, p)).collect();
    if pods.is_empty() {
        return None;
    }
    let Some((name, p, _)) = pods.iter().find(|(_, _, c)| *c) else {
        return Some(json!({"connected": false}));
    };
    let part = |k: &str| pct(&p[k]).map(|v| json!({"percent": v, "charging": false}));
    Some(json!({
        "connected": true,
        "name": name,
        "left": part("device_batteryLevelLeft"),
        "right": part("device_batteryLevelRight"),
        "case": part("device_batteryLevelCase"),
    }))
}

/// Last `system_profiler` document (it takes ~0.2 s, so the device and AirPods loops share it).
static SP: Mutex<Option<(Instant, Value)>> = Mutex::new(None);

const SP_ARGS: [&str; 2] = ["SPBluetoothDataType", "-json"];

fn store(text: &str) -> Option<Value> {
    let v: Value = serde_json::from_str(text).ok()?;
    *SP.lock() = Some((Instant::now(), v.clone()));
    Some(v)
}

async fn sp_doc(max_age: Duration) -> Result<Value, ApiError> {
    if let Some((t, v)) = SP.lock().as_ref() {
        if t.elapsed() < max_age {
            return Ok(v.clone());
        }
    }
    let out = cmd::run("/usr/sbin/system_profiler", &SP_ARGS, T).await;
    if !out.ok() {
        return Err(ApiError::internal(format!("system_profiler failed: {}", out.stderr.trim())));
    }
    store(&out.stdout).ok_or_else(|| ApiError::internal("system_profiler returned invalid JSON"))
}

pub async fn bt_nodes() -> Result<Vec<BtNode>, ApiError> {
    Ok(parse_sp_nodes(&sp_doc(Duration::from_secs(2)).await?))
}

/// Re-read the Bluetooth state for the AirPods loop.
pub async fn airpods_poll() {
    let _ = sp_doc(Duration::from_secs(2)).await;
}

fn blueutil() -> Option<&'static str> {
    // LaunchAgents get a minimal PATH, so look in the Homebrew prefixes too.
    ["/opt/homebrew/bin/blueutil", "/usr/local/bin/blueutil"].into_iter().find(|p| std::path::Path::new(p).is_file()).or(cmd::which("blueutil").then_some("blueutil"))
}

/// Whether connect/disconnect works on this machine (`brew install blueutil`).
pub fn bt_can_connect() -> bool {
    blueutil().is_some()
}

/// Connect (`on`) or disconnect a paired device by address via `blueutil`.
pub async fn bt_connect(address: &str, on: bool) -> Result<(), ApiError> {
    let bin = blueutil().ok_or_else(|| ApiError::unsupported("blueutil not installed (brew install blueutil)"))?;
    let addr = address.replace(':', "-").to_lowercase();
    let out = cmd::run(bin, &[if on { "--connect" } else { "--disconnect" }, &addr], T).await;
    if out.ok() {
        *SP.lock() = None;
        return Ok(());
    }
    let reason = [out.stderr.trim(), out.stdout.trim()].into_iter().find(|s| !s.is_empty()).unwrap_or("no response").to_string();
    Err(ApiError::Conflict(format!("Bluetooth {} failed: {reason}", if on { "connect" } else { "disconnect" })))
}

/// AirPods from the shared `system_profiler` snapshot (`None` = none paired). The first call fills it
/// synchronously (≈0.2 s) so the `airpods` cap can be decided at startup.
pub fn airpods_status() -> Option<Value> {
    let cached = SP.lock().as_ref().map(|(_, v)| v.clone());
    let doc = match cached {
        Some(v) => v,
        None => {
            let out = cmd::std_command("/usr/sbin/system_profiler").args(SP_ARGS).output().ok()?;
            store(&String::from_utf8_lossy(&out.stdout))?
        }
    };
    parse_sp_airpods(&doc)
}

/// No helper process on macOS: the OS reports AirPods batteries itself.
pub fn airpods_helper_default() -> Option<std::path::PathBuf> {
    None
}

pub async fn ensure_airpods_helper(_exe: &std::path::Path) {}

/// A running game: a process from the user's list or one started from a Steam library.
/// `ps -axo comm=` prints each executable's full path on macOS.
pub async fn game_running(patterns: &[String]) -> Option<String> {
    let out = cmd::run("ps", &["-axo", "comm="], T).await;
    out.stdout.lines().map(str::trim).find_map(|path| {
        let name = path.rsplit('/').next().unwrap_or(path);
        super::is_game_process(name, path, patterns).then(|| super::game_label(name))
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn cyberghost_is_separate_from_the_phone_route() {
        let list = parse_nc_list(r#"* (Connected) ABC VPN (io.tailscale.ipn.macsys) "Tailscale" [VPN:io.tailscale.ipn.macsys]
* (Disconnected) DEF IPSec "CyberGhost VPN" [IPSec]"#);
        assert_eq!(list.len(),2);
        assert!(tailscale(&list[0]) && !cyberghost(&list[0]));
        assert!(cyberghost(&list[1]) && !tailscale(&list[1]));
    }

    use super::*;

    const NC: &str = r#"Available network connection services in the current set (*=enabled):
* (Disconnected)   3E2A1C22-C248-4C4B-BFBE-19E73697370B PPP --> USB Controls "USB Controls"                   [PPP:Modem]
* (Connected)      A1B2C3D4-0000-1111-2222-333344445555 VPN (com.wireguard.macos) "Home WG"  [VPN:com.wireguard.macos]
  (Disconnected)   B1B2C3D4-0000-1111-2222-333344445555 IPSec              "Office"     [IPSec]
* (Disconnected)   C1B2C3D4-0000-1111-2222-333344445555 PPP --> L2TP       "Legacy (L2TP)" [PPP:L2TP]
"#;

    #[test]
    fn nc_list() {
        let s = parse_nc_list(NC);
        assert_eq!(s.len(), 3);
        assert_eq!(s[0], NcService { id: "A1B2C3D4-0000-1111-2222-333344445555".into(), name: "Home WG".into(), kind: "VPN:com.wireguard.macos".into(), status: "Connected".into() });
        assert_eq!(tunnel(&s[0].kind), "macos");
        assert_eq!(s[1].name, "Office");
        assert_eq!(tunnel(&s[1].kind), "IPSec");
        assert_eq!(s[2].name, "Legacy (L2TP)");
        assert_eq!(s[2].status, "Disconnected");
        assert!(parse_nc_list("").is_empty());
    }

    fn doc() -> Value {
        json!({"SPBluetoothDataType": [{
            "controller_properties": {"controller_state": "attrib_on"},
            "device_connected": [
                {"Tobin's AirPods Pro": {"device_address": "70:8C:F2:F3:03:D2", "device_batteryLevelCase": "35%",
                    "device_batteryLevelLeft": "90%", "device_batteryLevelRight": "100%", "device_minorType": "Headphones",
                    "device_vendorID": "0x004C"}},
                {"Magic Mouse": {"device_address": "4C:57:CA:EF:7A:DA", "device_batteryLevelMain": "64%", "device_minorType": "Mouse"}}
            ],
            "device_not_connected": [
                {"WH-CH700N": {"device_address": "CC:98:8B:99:11:94", "device_minorType": "Headset"}},
                {"Dana’s AirPods": {"device_address": "B8:5D:0A:4E:3E:A8", "device_batteryLevelLeft": "50%", "device_vendorID": "0x004C"}}
            ]
        }]})
    }

    #[test]
    fn nodes() {
        let n = parse_sp_nodes(&doc());
        assert_eq!(n.len(), 4);
        assert_eq!(n[0].id, "70:8C:F2:F3:03:D2");
        assert_eq!(n[0].battery, Some(90.0));
        assert_eq!(n[1].battery, Some(64.0));
        assert_eq!(n[2].connected, Some(false));
        assert_eq!(n[3].battery, None, "stale battery of a disconnected device is hidden");
        let g = super::super::group_nodes(&n);
        assert_eq!(g[0]["connected"], true);
        assert_eq!(g.iter().filter(|d| d["connected"] == true).count(), 2);
    }

    #[test]
    fn airpods() {
        let a = parse_sp_airpods(&doc()).unwrap();
        assert_eq!(a["connected"], true);
        assert_eq!(a["name"], "Tobin's AirPods Pro");
        assert_eq!(a["left"]["percent"], 90.0);
        assert_eq!(a["case"]["percent"], 35.0);

        let mut d = doc();
        d["SPBluetoothDataType"][0]["device_connected"] = json!([]);
        assert_eq!(parse_sp_airpods(&d).unwrap(), json!({"connected": false}));
        d["SPBluetoothDataType"][0]["device_not_connected"] = json!([{"Mouse": {"device_address": "11:22:33:44:55:66"}}]);
        assert!(parse_sp_airpods(&d).is_none());
    }

    #[test]
    #[ignore = "live: reads Bluetooth / scutil"]
    fn live() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        println!("{:?}", airpods_status());
        println!("{:#?}", rt.block_on(bt_nodes()));
        println!("{}", rt.block_on(vpn_status()).unwrap());
        println!("blueutil: {:?}", blueutil());
    }
}

/// The IPVanish macOS app keeps its settings elsewhere (not parsed yet).
pub fn ipvanish_dir() -> Option<std::path::PathBuf> {
    None
}

/// Raw output of three ICMP echo probes (parsed by `super::parse_ping`; -W is milliseconds on macOS).
pub async fn ping_raw(host: &str) -> String {
    cmd::run("/sbin/ping", &["-n", "-c", "3", "-W", "1000", host], std::time::Duration::from_secs(10)).await.stdout
}
