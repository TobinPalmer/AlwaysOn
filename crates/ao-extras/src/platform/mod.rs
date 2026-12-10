//! OS-specific bits for the VPN and Bluetooth feeds.
//!
//! Every backend exposes the same functions; unsupported platforms return `ApiError::Unsupported`.
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::*;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::*;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::*;

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
mod other;
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub use other::*;

use serde_json::{json, Value};
use std::collections::BTreeMap;

/// One raw PnP / BlueZ node.
#[derive(Debug, Clone, Default)]
pub struct BtNode {
    pub id: String,
    pub name: String,
    pub connected: Option<bool>,
    pub battery: Option<f64>,
    pub present: bool,
}

/// Path fragments (lower-case, `/` separators) of launcher-managed game installs.
const GAME_DIRS: [&str; 7] =
    ["/steamapps/common/", "/epic games/", "/xboxgames/", "/gog galaxy/games/", "/riot games/", "/ea games/", "/ubisoft game launcher/games/"];

/// Always-running helpers that live inside game folders (wallpaper engines, launchers, crash handlers).
const NOT_GAMES: [&str; 22] = [
    "wallpaper32",
    "wallpaper64",
    "webwallpaper32",
    "ui32",
    "steam",
    "steamwebhelper",
    "steamservice",
    "epicgameslauncher",
    "epicwebhelper",
    "riotclientservices",
    "riotclientux",
    "riotclientuxrender",
    "riotclientcrashhandler",
    "vgtray",
    "vgc",
    "eadesktop",
    "eabackgroundservice",
    "crashpad_handler",
    "unitycrashhandler64",
    "unitycrashhandler32",
    "crashreportclient",
    "upc",
];

/// Is this process a game? `patterns` = the user's game list (the miner's `rules.pause_processes`,
/// case-insensitive, `.exe` optional); otherwise anything running from a launcher's game folder.
pub fn is_game_process(name: &str, path: &str, patterns: &[String]) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    let base = lower.strip_suffix(".exe").unwrap_or(&lower);
    if base.is_empty() || NOT_GAMES.contains(&base) {
        return false;
    }
    if patterns.iter().any(|p| {
        let p = p.trim().to_ascii_lowercase();
        !p.is_empty() && p.strip_suffix(".exe").unwrap_or(&p) == base
    }) {
        return true;
    }
    let p = path.to_ascii_lowercase().replace('\\', "/");
    GAME_DIRS.iter().any(|d| p.contains(d))
}

/// Display name for a process (`Cyberpunk2077.exe` → `Cyberpunk2077`).
pub fn game_label(name: &str) -> String {
    let n = name.trim();
    n.strip_suffix(".exe").or_else(|| n.strip_suffix(".EXE")).unwrap_or(n).to_string()
}

/// Windows probe output: `{state: SHQueryUserNotificationState, fg: foreground process name,
/// procs: [{n: name, p: path}]}`. State 3 (`QUNS_RUNNING_D3D_FULL_SCREEN`) = an exclusive
/// fullscreen Direct3D app (a game) owns the screen.
pub fn parse_game_probe(v: &Value, patterns: &[String]) -> Option<String> {
    if v["state"].as_i64() == Some(3) {
        let fg = v["fg"].as_str().map(game_label).filter(|s| !s.is_empty());
        return Some(fg.unwrap_or_else(|| "A fullscreen game".into()));
    }
    let procs = match &v["procs"] {
        Value::Array(a) => a.clone(),
        o @ Value::Object(_) => vec![o.clone()],
        _ => vec![],
    };
    procs.iter().find_map(|p| {
        let n = p["n"].as_str().unwrap_or_default();
        is_game_process(n, p["p"].as_str().unwrap_or_default(), patterns).then(|| game_label(n))
    })
}

/// Extract the 12-hex-digit Bluetooth address from a Windows device instance id.
pub fn mac_from_instance(id: &str) -> Option<String> {
    let up = id.to_ascii_uppercase();
    let b = up.as_bytes();
    // candidates: DEV_XXXXXXXXXXXX, _DEVXXXXXXXXXXXX, &XXXXXXXXXXXX_C00000000
    for pat in ["DEV_", "_DEV", "&"] {
        let mut from = 0;
        while let Some(i) = up[from..].find(pat) {
            let s = from + i + pat.len();
            if s + 12 <= b.len() && b[s..s + 12].iter().all(|c| c.is_ascii_hexdigit()) {
                let end_ok = s + 12 == b.len() || matches!(b[s + 12], b'_' | b'\\' | b'&');
                if end_ok {
                    let h = &up[s..s + 12];
                    return Some((0..6).map(|k| &h[k * 2..k * 2 + 2]).collect::<Vec<_>>().join(":"));
                }
            }
            from = from + i + 1;
        }
    }
    None
}

/// Group nodes by device address into `[{name, address, connected, battery, kind}]`.
pub fn group_nodes(nodes: &[BtNode]) -> Vec<Value> {
    #[derive(Default)]
    struct D {
        name: Option<String>,
        fallback: Option<String>,
        connected: bool,
        battery: Option<f64>,
        le: bool,
        classic: bool,
        present: bool,
    }
    let mut by: BTreeMap<String, D> = BTreeMap::new();
    for n in nodes {
        let Some(mac) = mac_from_instance(&n.id).or_else(|| if n.id.contains(':') { Some(n.id.to_uppercase()) } else { None }) else {
            continue;
        };
        let d = by.entry(mac).or_default();
        let up = n.id.to_ascii_uppercase();
        let primary = up.starts_with("BTHENUM\\DEV_") || up.starts_with("BTHLE\\DEV_") || n.id.contains(':');
        if primary && !n.name.is_empty() {
            d.name = Some(n.name.clone());
        } else if d.fallback.is_none() && !n.name.is_empty() {
            d.fallback = Some(n.name.clone());
        }
        d.le |= up.starts_with("BTHLE");
        d.classic |= up.starts_with("BTHENUM");
        d.present |= n.present;
        d.connected |= n.connected.unwrap_or(false);
        if let Some(b) = n.battery {
            d.battery = Some(d.battery.map_or(b, |x: f64| x.max(b)));
        }
    }
    let mut v: Vec<Value> = by
        .into_iter()
        .map(|(mac, d)| {
            json!({
                "address": mac,
                "name": d.name.or(d.fallback).unwrap_or_else(|| mac.clone()),
                "connected": d.connected,
                "battery": d.battery,
                "kind": if d.le && !d.classic { "le" } else { "classic" },
            })
        })
        .collect();
    v.sort_by(|a, b| {
        b["connected"].as_bool().cmp(&a["connected"].as_bool()).then_with(|| a["name"].as_str().cmp(&b["name"].as_str()))
    });
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macs() {
        assert_eq!(mac_from_instance(r"BTHENUM\DEV_A0B1C2D3E4F5\7&2A1B&0&BLUETOOTHDEVICE_A0B1C2D3E4F5").as_deref(), Some("A0:B1:C2:D3:E4:F5"));
        assert_eq!(
            mac_from_instance(r"BTHENUM\{0000111E-0000-1000-8000-00805F9B34FB}_VID&0001004C_PID&2014\7&1D2E&0&A0B1C2D3E4F5_C00000000").as_deref(),
            Some("A0:B1:C2:D3:E4:F5")
        );
        assert_eq!(mac_from_instance(r"BTHLE\DEV_d0c1b2a3f4e5\8&123&0&D0C1B2A3F4E5").as_deref(), Some("D0:C1:B2:A3:F4:E5"));
        assert_eq!(mac_from_instance(r"BTHLEDEVICE\{00001800-0000-1000-8000-00805F9B34FB}_DEVD0C1B2A3F4E5\9&1&0&0001").as_deref(), Some("D0:C1:B2:A3:F4:E5"));
        assert_eq!(mac_from_instance(r"USB\VID_8087&PID_0026\5&1"), None);
    }

    #[test]
    fn games() {
        let pats = vec!["Valorant.exe".to_string(), "  ".to_string()];
        assert!(is_game_process("VALORANT.exe", "", &pats));
        assert!(is_game_process("eldenring.exe", r"D:\SteamLibrary\steamapps\common\ELDEN RING\Game\eldenring.exe", &[]));
        assert!(!is_game_process("wallpaper64.exe", r"C:\Program Files (x86)\Steam\steamapps\common\wallpaper_engine\wallpaper64.exe", &[]));
        assert!(!is_game_process("chrome.exe", r"C:\Program Files\Google\Chrome\Application\chrome.exe", &pats));
        assert!(is_game_process("Hades", "/home/u/.local/share/Steam/steamapps/common/Hades/Hades", &[]));
        let probe = json!({"state": 5, "fg": "explorer", "procs": [
            {"n": "steamwebhelper", "p": r"C:\Program Files (x86)\Steam\steamapps\common\x\steamwebhelper.exe"},
            {"n": "Cyberpunk2077", "p": r"E:\Epic Games\Cyberpunk 2077\bin\x64\Cyberpunk2077.exe"}]});
        assert_eq!(parse_game_probe(&probe, &[]).as_deref(), Some("Cyberpunk2077"));
        assert_eq!(parse_game_probe(&json!({"state": 3, "fg": "Game.exe", "procs": null}), &[]).as_deref(), Some("Game"));
        assert_eq!(parse_game_probe(&json!({"state": 2, "fg": "vlc", "procs": {"n": "vlc", "p": "C:/x/vlc.exe"}}), &[]), None);
    }

    #[test]
    fn grouping() {
        let nodes = vec![
            BtNode { id: r"BTHENUM\DEV_A0B1C2D3E4F5\x".into(), name: "AirPods Pro".into(), connected: Some(true), battery: None, present: true },
            BtNode { id: r"BTHENUM\{0000111E-0000-1000-8000-00805F9B34FB}_VID&0001004C\7&1&0&A0B1C2D3E4F5_C00000000".into(), name: "AirPods Pro Hands-Free".into(), connected: None, battery: Some(80.0), present: true },
            BtNode { id: r"BTHLE\DEV_112233445566\y".into(), name: "MX Master".into(), connected: Some(false), battery: None, present: true },
        ];
        let g = group_nodes(&nodes);
        assert_eq!(g.len(), 2);
        assert_eq!(g[0]["name"], "AirPods Pro");
        assert_eq!(g[0]["battery"], 80.0);
        assert_eq!(g[1]["kind"], "le");
    }
}
