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
