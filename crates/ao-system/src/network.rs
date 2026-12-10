//! Network status (`network` topic), ping, Cloudflare speed test, Wake-on-LAN and LAN devices.
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use ao_core::actions::spec;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::platform::{self, ArpEntry, WifiInfo};
use crate::util::{args, round};

const PUBLIC_IP_TTL: Duration = Duration::from_secs(600);
const SPEED_HOST: &str = "https://speed.cloudflare.com";

// ───────────────────────────── parsers (pure, tested) ─────────────────────────────

#[cfg_attr(not(windows), allow(dead_code))]
fn kv(line: &str) -> Option<(String, String)> {
    let (k, v) = line.split_once(':')?;
    Some((k.trim().to_ascii_lowercase(), v.trim().to_string()))
}

fn non_empty(s: String) -> Option<String> {
    let t = s.trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// `netsh wlan show interfaces` (English). Returns the first connected interface, or the first
/// interface if none is connected. `None` when there is no WLAN interface at all.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_netsh_wlan(text: &str) -> Option<WifiInfo> {
    let mut all: Vec<WifiInfo> = Vec::new();
    let mut cur: Option<WifiInfo> = None;
    for line in text.lines() {
        let Some((k, v)) = kv(line) else { continue };
        if k == "name" {
            if let Some(c) = cur.take() {
                all.push(c);
            }
            cur = Some(WifiInfo { interface: non_empty(v), ..Default::default() });
            continue;
        }
        let Some(c) = cur.as_mut() else { continue };
        match k.as_str() {
            "ssid" => c.ssid = non_empty(v),
            "bssid" | "ap bssid" => c.bssid = non_empty(v.to_ascii_lowercase()),
            "state" => c.state = non_empty(v.to_ascii_lowercase()),
            "radio type" => c.radio = non_empty(v),
            "band" => c.band = non_empty(v),
            "channel" => c.channel = v.parse().ok(),
            "authentication" => c.auth = non_empty(v),
            "receive rate (mbps)" => c.rx_mbps = v.parse().ok(),
            "transmit rate (mbps)" => c.tx_mbps = v.parse().ok(),
            "signal" => c.signal = v.trim_end_matches('%').trim().parse::<u8>().ok().map(|s| s.min(100)),
            _ => {}
        }
    }
    if let Some(c) = cur.take() {
        all.push(c);
    }
    let idx = all.iter().position(|w| w.state.as_deref() == Some("connected")).unwrap_or(0);
    (!all.is_empty()).then(|| all.swap_remove(idx))
}

/// Split an `nmcli -t` line on unescaped `:` (nmcli escapes `:` and `\` with a backslash).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn nmcli_split(line: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut esc = false;
    for ch in line.chars() {
        if esc {
            out.last_mut().unwrap().push(ch);
            esc = false;
        } else if ch == '\\' {
            esc = true;
        } else if ch == ':' {
            out.push(String::new());
        } else {
            out.last_mut().unwrap().push(ch);
        }
    }
    out
}

/// `nmcli -t -f ACTIVE,SSID,SIGNAL,BSSID,CHAN,RATE,SECURITY dev wifi`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_nmcli_wifi(text: &str) -> Option<WifiInfo> {
    for line in text.lines() {
        let f = nmcli_split(line);
        if f.len() < 7 || f[0] != "yes" {
            continue;
        }
        let rate = f[5].split_whitespace().next().and_then(|r| r.parse::<f64>().ok());
        let channel: Option<u32> = f[4].parse().ok();
        return Some(WifiInfo {
            ssid: non_empty(f[1].clone()),
            signal: f[2].parse::<u8>().ok().map(|s| s.min(100)),
            bssid: non_empty(f[3].to_ascii_lowercase()),
            channel,
            band: channel.map(|c| if c > 14 { if c > 177 { "6 GHz" } else { "5 GHz" } } else { "2.4 GHz" }.to_string()),
            rx_mbps: rate,
            tx_mbps: rate,
            auth: non_empty(f[6].clone()),
            state: Some("connected".into()),
            ..Default::default()
        });
    }
    None
}

/// Parse a MAC in `aa:bb:cc:dd:ee:ff`, `aa-bb-…`, `aabb.ccdd.eeff`, `aabbccddeeff` or BSD's
/// shortened `a:b:c:d:e:f` form.
pub fn parse_mac(s: &str) -> Option<[u8; 6]> {
    let s = s.trim();
    let parts: Vec<&str> = s.split([':', '-']).collect();
    let mut out = [0u8; 6];
    if parts.len() == 6 {
        for (i, p) in parts.iter().enumerate() {
            if p.is_empty() || p.len() > 2 {
                return None;
            }
            out[i] = u8::from_str_radix(p, 16).ok()?;
        }
        return Some(out);
    }
    let hex: String = s.chars().filter(|c| *c != '.').collect();
    if hex.len() == 12 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        for i in 0..6 {
            out[i] = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()?;
        }
        return Some(out);
    }
    None
}

pub fn fmt_mac(m: &[u8; 6]) -> String {
    m.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":")
}

/// Hide broadcast / multicast / incomplete neighbours.
fn interesting_neighbour(ip: &str, mac: &[u8; 6]) -> bool {
    if mac == &[0; 6] || mac == &[0xff; 6] || (mac[0] == 0x01 && mac[1] == 0x00 && mac[2] == 0x5e) || (mac[0] == 0x33 && mac[1] == 0x33) {
        return false;
    }
    match ip.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => !(v4.is_multicast() || v4.is_broadcast() || v4.octets()[3] == 255 || v4.is_unspecified()),
        Ok(IpAddr::V6(v6)) => !v6.is_multicast(),
        Err(_) => false,
    }
}

/// `arp -a` on Windows.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_arp_windows(text: &str) -> Vec<ArpEntry> {
    let mut out = Vec::new();
    let mut iface: Option<String> = None;
    for line in text.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("Interface:") {
            iface = rest.split("---").next().map(|s| s.trim().to_string());
            continue;
        }
        let cols: Vec<&str> = t.split_whitespace().collect();
        if cols.len() < 3 {
            continue;
        }
        let (ip, mac, kind) = (cols[0], cols[1], cols[2]);
        if ip.parse::<IpAddr>().is_err() {
            continue;
        }
        let Some(m) = parse_mac(mac) else { continue };
        if !interesting_neighbour(ip, &m) {
            continue;
        }
        out.push(ArpEntry { ip: ip.into(), mac: fmt_mac(&m), kind: kind.to_ascii_lowercase(), iface: iface.clone() });
    }
    out
}

/// `ip neigh` on Linux.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_ip_neigh(text: &str) -> Vec<ArpEntry> {
    let mut out = Vec::new();
    for line in text.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        let Some(ip) = cols.first() else { continue };
        let Some(li) = cols.iter().position(|c| *c == "lladdr") else { continue };
        let Some(m) = cols.get(li + 1).and_then(|m| parse_mac(m)) else { continue };
        if !interesting_neighbour(ip, &m) {
            continue;
        }
        let iface = cols.iter().position(|c| *c == "dev").and_then(|i| cols.get(i + 1)).map(|s| s.to_string());
        let kind = cols.last().map(|s| s.to_ascii_lowercase()).unwrap_or_default();
        out.push(ArpEntry { ip: ip.to_string(), mac: fmt_mac(&m), kind, iface });
    }
    out
}

/// `arp -an` on macOS / BSD: `? (192.168.1.1) at a:b:c:d:e:f on en0 ifscope [ethernet]`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn parse_arp_bsd(text: &str) -> Vec<ArpEntry> {
    let mut out = Vec::new();
    for line in text.lines() {
        let Some(ip) = line.split_once('(').and_then(|(_, r)| r.split_once(')')).map(|(ip, _)| ip.trim()) else { continue };
        let cols: Vec<&str> = line.split_whitespace().collect();
        let Some(ai) = cols.iter().position(|c| *c == "at") else { continue };
        let Some(m) = cols.get(ai + 1).and_then(|m| parse_mac(m)) else { continue };
        if !interesting_neighbour(ip, &m) {
            continue;
        }
        let iface = cols.iter().position(|c| *c == "on").and_then(|i| cols.get(i + 1)).map(|s| s.to_string());
        let kind = if line.contains("permanent") { "static" } else { "dynamic" };
        out.push(ArpEntry { ip: ip.to_string(), mac: fmt_mac(&m), kind: kind.into(), iface });
    }
    out
}

/// `getent hosts <ip>`: `192.168.1.1     router.lan router` → first name.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_getent_hosts(text: &str) -> Option<String> {
    let line = text.lines().find(|l| !l.trim().is_empty())?;
    let mut cols = line.split_whitespace();
    let ip = cols.next()?;
    let name = cols.next()?.trim_end_matches('.');
    (!name.is_empty() && name != ip).then(|| name.to_string())
}

/// Small OUI table for vendors commonly found on home LANs (best effort, not exhaustive).
const OUI: &[(&str, &str)] = &[
    ("00:03:93", "Apple"), ("00:0a:95", "Apple"), ("00:1b:63", "Apple"), ("00:25:00", "Apple"), ("28:cf:e9", "Apple"),
    ("3c:22:fb", "Apple"), ("78:ca:39", "Apple"), ("8c:85:90", "Apple"), ("a4:83:e7", "Apple"), ("ac:bc:32", "Apple"),
    ("f0:18:98", "Apple"),
    ("b8:27:eb", "Raspberry Pi"), ("dc:a6:32", "Raspberry Pi"), ("e4:5f:01", "Raspberry Pi"), ("d8:3a:dd", "Raspberry Pi"),
    ("2c:cf:67", "Raspberry Pi"),
    ("24:0a:c4", "Espressif"), ("24:6f:28", "Espressif"), ("30:ae:a4", "Espressif"), ("84:cc:a8", "Espressif"),
    ("a4:cf:12", "Espressif"), ("bc:dd:c2", "Espressif"), ("cc:50:e3", "Espressif"), ("ec:fa:bc", "Espressif"),
    ("7c:9e:bd", "Espressif"), ("08:3a:f2", "Espressif"), ("3c:61:05", "Espressif"), ("48:3f:da", "Espressif"),
    ("c8:2b:96", "Espressif"),
    ("00:15:5d", "Hyper-V"), ("00:50:56", "VMware"), ("00:0c:29", "VMware"), ("00:05:69", "VMware"),
    ("08:00:27", "VirtualBox"), ("52:54:00", "QEMU/KVM"), ("02:42:ac", "Docker"),
    ("00:11:32", "Synology"), ("24:5e:be", "QNAP"), ("00:08:9b", "QNAP"),
    ("f4:f5:d8", "Google"), ("54:60:09", "Google"), ("3c:5a:b4", "Google"), ("f8:8f:ca", "Google"), ("48:d6:d5", "Google"),
    ("1c:f2:9a", "Google"), ("18:b4:30", "Nest"), ("64:16:66", "Nest"),
    ("74:c2:46", "Amazon"), ("f0:27:2d", "Amazon"), ("68:54:fd", "Amazon"), ("fc:65:de", "Amazon"), ("44:65:0d", "Amazon"),
    ("0c:47:c9", "Amazon"), ("a0:02:dc", "Amazon"), ("84:d6:d0", "Amazon"),
    ("00:0e:58", "Sonos"), ("48:a6:b8", "Sonos"), ("5c:aa:fd", "Sonos"), ("94:9f:3e", "Sonos"), ("b8:e9:37", "Sonos"),
    ("78:28:ca", "Sonos"),
    ("00:16:32", "Samsung"), ("5c:0a:5b", "Samsung"), ("8c:77:12", "Samsung"),
    ("00:d9:d1", "Sony"), ("00:04:1f", "Sony"), ("fc:0f:e6", "Sony"), ("70:9e:29", "Sony"),
    ("00:09:bf", "Nintendo"), ("00:17:ab", "Nintendo"), ("98:b6:e9", "Nintendo"),
    ("00:50:f2", "Microsoft"), ("28:18:78", "Microsoft"), ("7c:1e:52", "Microsoft"), ("60:45:bd", "Microsoft"),
    ("00:1b:21", "Intel"), ("3c:97:0e", "Intel"), ("8c:8d:28", "Intel"), ("00:e0:4c", "Realtek"),
    ("50:c7:bf", "TP-Link"), ("14:cc:20", "TP-Link"), ("60:e3:27", "TP-Link"), ("98:da:c4", "TP-Link"), ("c0:06:c3", "TP-Link"),
    ("ec:08:6b", "TP-Link"), ("f4:f2:6d", "TP-Link"), ("b0:be:76", "TP-Link"),
    ("00:14:6c", "Netgear"), ("20:4e:7f", "Netgear"), ("a0:40:a0", "Netgear"), ("c0:3f:0e", "Netgear"), ("9c:3d:cf", "Netgear"),
    ("00:27:22", "Ubiquiti"), ("24:a4:3c", "Ubiquiti"), ("44:d9:e7", "Ubiquiti"), ("78:8a:20", "Ubiquiti"),
    ("80:2a:a8", "Ubiquiti"), ("f0:9f:c2", "Ubiquiti"), ("fc:ec:da", "Ubiquiti"), ("18:e8:29", "Ubiquiti"), ("74:83:c2", "Ubiquiti"),
    ("04:d9:f5", "ASUS"), ("00:1a:92", "ASUS"), ("2c:56:dc", "ASUS"), ("ac:22:0b", "ASUS"), ("50:46:5d", "ASUS"),
    ("1c:87:2c", "ASUS"), ("08:60:6e", "ASUS"),
    ("b4:2e:99", "Gigabyte"), ("1c:1b:0d", "Gigabyte"), ("50:e5:49", "Gigabyte"), ("e0:d5:5e", "Gigabyte"),
    ("9c:6b:00", "ASRock"), ("bc:5f:f4", "ASRock"), ("70:85:c2", "ASRock"),
    ("00:17:88", "Philips Hue"), ("ec:b5:fa", "Philips Hue"),
    ("b0:a7:37", "Roku"), ("dc:3a:5e", "Roku"), ("cc:6d:a0", "Roku"), ("08:05:81", "Roku"),
    ("64:09:80", "Xiaomi"), ("28:6c:07", "Xiaomi"), ("50:8f:4c", "Xiaomi"), ("78:11:dc", "Xiaomi"), ("7c:49:eb", "Xiaomi"),
    ("00:14:22", "Dell"), ("f8:bc:12", "Dell"), ("b8:ca:3a", "Dell"), ("18:db:f2", "Dell"), ("d4:be:d9", "Dell"),
    ("00:21:70", "Dell"),
    ("00:1b:78", "HP"), ("3c:d9:2b", "HP"), ("9c:8e:99", "HP"), ("70:5a:0f", "HP"), ("a0:d3:c1", "HP"), ("10:1f:74", "HP"),
    ("f4:39:09", "HP"),
    ("00:80:77", "Brother"), ("30:05:5c", "Brother"), ("00:1e:8f", "Canon"), ("18:0c:ac", "Canon"),
    ("00:26:ab", "Epson"), ("64:eb:8c", "Epson"),
    ("00:1c:62", "LG"), ("10:68:3f", "LG"), ("a8:23:fe", "LG"), ("cc:2d:8c", "LG"),
    ("00:04:0e", "AVM"), ("2c:91:ab", "AVM"), ("3c:a6:2f", "AVM"), ("7c:ff:4d", "AVM"), ("c8:0e:14", "AVM"),
    ("4c:5e:0c", "MikroTik"), ("6c:3b:6b", "MikroTik"), ("b8:69:f4", "MikroTik"), ("cc:2d:e0", "MikroTik"),
    ("e4:8d:8c", "MikroTik"), ("d4:ca:6d", "MikroTik"), ("48:8f:5a", "MikroTik"),
    ("00:04:4b", "NVIDIA"), ("48:b0:2d", "NVIDIA"),
];

/// Vendor for a MAC from the built-in OUI table; locally administered (randomised / virtual)
/// addresses report `Private`.
pub fn mac_vendor(mac: &str) -> Option<&'static str> {
    let m = parse_mac(mac)?;
    let prefix = format!("{:02x}:{:02x}:{:02x}", m[0], m[1], m[2]);
    if let Some((_, v)) = OUI.iter().find(|(p, _)| *p == prefix) {
        return Some(v);
    }
    (m[0] & 0x02 != 0).then_some("Private")
}

const RDNS_TTL: Duration = Duration::from_secs(600);
type RdnsCache = std::collections::HashMap<IpAddr, (Instant, Option<String>)>;
static RDNS: Lazy<Mutex<RdnsCache>> = Lazy::new(Default::default);

/// Cached reverse lookup. The lookup keeps running in the background after `wait` so a slow
/// resolver still fills the cache for the next request.
pub(crate) async fn hostname_for(ip: IpAddr, wait: Duration) -> Option<String> {
    if let Some((t, v)) = RDNS.lock().get(&ip) {
        if t.elapsed() < RDNS_TTL {
            return v.clone();
        }
    }
    let h = tokio::spawn(async move {
        let r = platform::reverse_dns(ip).await;
        RDNS.lock().insert(ip, (Instant::now(), r.clone()));
        r
    });
    tokio::time::timeout(wait, h).await.ok()?.ok()?
}

#[derive(Debug, Serialize)]
pub struct LanDevice {
    #[serde(flatten)]
    pub entry: ArpEntry,
    pub hostname: Option<String>,
    pub vendor: Option<&'static str>,
    /// `false` when the MAC is randomised/locally administered (private Wi-Fi addresses change, so
    /// a magic packet can't target them) or multicast; otherwise `null` — whether a NIC answers
    /// Wake-on-LAN can't be read over the network.
    pub wakeable: Option<bool>,
}

/// See [`LanDevice::wakeable`].
fn mac_wakeable(mac: &str) -> Option<bool> {
    let first = u8::from_str_radix(mac.get(..2)?, 16).ok()?;
    if first & 0x03 != 0 {
        Some(false)
    } else {
        None
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PingResult {
    pub host: String,
    pub sent: u32,
    pub received: u32,
    pub loss_pct: f64,
    pub times_ms: Vec<f64>,
    pub min_ms: Option<f64>,
    pub avg_ms: Option<f64>,
    pub max_ms: Option<f64>,
    pub ip: Option<String>,
}

static RE_TIME: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)time\s*[=<]\s*([\d.]+)\s*ms").unwrap());
static RE_WIN_STATS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)Sent\s*=\s*(\d+),\s*Received\s*=\s*(\d+)").unwrap());
static RE_UNIX_STATS: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s+packets transmitted,\s*(\d+)\s+(?:packets\s+)?received").unwrap());
static RE_IP: Lazy<Regex> = Lazy::new(|| Regex::new(r"[\[(]([0-9a-fA-F:.]+)[\])]").unwrap());

/// Output of Windows `ping -n`, Linux `ping -c` or macOS `ping -c`.
pub fn parse_ping(host: &str, text: &str) -> PingResult {
    let times: Vec<f64> = RE_TIME.captures_iter(text).filter_map(|c| c[1].parse::<f64>().ok()).collect();
    let (sent, received) = RE_WIN_STATS
        .captures(text)
        .or_else(|| RE_UNIX_STATS.captures(text))
        .map(|c| (c[1].parse().unwrap_or(0), c[2].parse().unwrap_or(0)))
        .unwrap_or((times.len() as u32, times.len() as u32));
    let ip = text
        .lines()
        .find(|l| l.trim_start().starts_with("Pinging") || l.starts_with("PING"))
        .and_then(|l| RE_IP.captures(l))
        .map(|c| c[1].to_string())
        .filter(|s| s.parse::<IpAddr>().is_ok())
        .or_else(|| host.parse::<IpAddr>().ok().map(|i| i.to_string()));
    let (min, avg, max) = if times.is_empty() {
        (None, None, None)
    } else {
        let min = times.iter().cloned().fold(f64::INFINITY, f64::min);
        let max = times.iter().cloned().fold(0.0, f64::max);
        (Some(min), Some(round(times.iter().sum::<f64>() / times.len() as f64, 2)), Some(max))
    };
    PingResult {
        host: host.into(),
        sent,
        received,
        loss_pct: if sent > 0 { round((sent.saturating_sub(received)) as f64 * 100.0 / sent as f64, 1) } else { 100.0 },
        times_ms: times,
        min_ms: min,
        avg_ms: avg,
        max_ms: max,
        ip,
    }
}

/// Hostnames / IPv4 / IPv6 only; never something that looks like a flag.
pub fn valid_host(h: &str) -> bool {
    !h.is_empty()
        && h.len() <= 253
        && !h.starts_with('-')
        && h.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '_' | '%'))
}

pub fn magic_packet(mac: &[u8; 6]) -> [u8; 102] {
    let mut p = [0xffu8; 102];
    for i in 0..16 {
        p[6 + i * 6..12 + i * 6].copy_from_slice(mac);
    }
    p
}

// ───────────────────────────── status ─────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct Iface {
    pub name: String,
    pub description: Option<String>,
    pub kind: &'static str,
    pub up: bool,
    pub mac: Option<String>,
    pub ipv4: Vec<String>,
    pub ipv6: Vec<String>,
    pub gateway: Option<String>,
    pub dns: Vec<String>,
    pub speed_mbps: Option<u64>,
    pub default: bool,
}

fn iface_kind(i: &netdev::Interface) -> &'static str {
    use netdev::interface::types::InterfaceType as T;
    let name = format!("{} {}", i.name, i.description.clone().unwrap_or_default()).to_ascii_lowercase();
    if i.is_loopback() || matches!(i.if_type, T::Loopback) {
        return "loopback";
    }
    if name.contains("vethernet") || name.contains("hyper-v") || name.contains("virtualbox") || name.contains("vmware") || name.starts_with("veth") || name.starts_with("docker") || name.starts_with("br-") {
        return "virtual";
    }
    if name.contains("tailscale") || name.contains("wireguard") || name.contains("zerotier") || name.contains("vpn") || name.starts_with("tun") || name.starts_with("wg") || matches!(i.if_type, T::Tunnel) {
        return "vpn";
    }
    if matches!(i.if_type, T::Wireless80211) || name.contains("wi-fi") || name.contains("wireless") || name.starts_with("wl") {
        return "wifi";
    }
    if matches!(i.if_type, T::Wwan | T::Wwanpp | T::Wwanpp2) {
        return "cellular";
    }
    if matches!(i.if_type, T::Ethernet) || name.starts_with("eth") || name.starts_with("en") {
        return "ethernet";
    }
    "other"
}

fn interfaces() -> Vec<Iface> {
    let mut v: Vec<Iface> = netdev::get_interfaces()
        .into_iter()
        .filter(|i| !i.ipv4.is_empty() || !i.ipv6.is_empty())
        .map(|i| {
            let kind = iface_kind(&i);
            let mac = i.mac_addr.map(|m| m.to_string().to_ascii_lowercase()).filter(|m| m != "00:00:00:00:00:00");
            Iface {
                name: i.friendly_name.clone().unwrap_or_else(|| i.name.clone()),
                description: i.description.clone(),
                kind,
                up: i.is_up(),
                mac,
                ipv4: i.ipv4.iter().map(|n| format!("{}/{}", n.addr(), n.prefix_len())).collect(),
                ipv6: i.ipv6.iter().map(|n| format!("{}/{}", n.addr(), n.prefix_len())).collect(),
                gateway: i.gateway.as_ref().and_then(|g| g.ipv4.first().map(|x| x.to_string()).or_else(|| g.ipv6.first().map(|x| x.to_string()))),
                dns: i.dns_servers.iter().map(|d| d.to_string()).collect(),
                speed_mbps: i.transmit_speed.or(i.receive_speed).map(|b| b / 1_000_000).filter(|s| *s > 0),
                default: i.default,
            }
        })
        .collect();
    v.sort_by_key(|i| (!i.default, i.kind == "loopback", i.kind == "virtual", i.name.clone()));
    v
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicIp {
    pub ip: String,
    pub country: Option<String>,
    pub colo: Option<String>,
    pub fetched_ms: i64,
}

static PUBLIC_IP: Lazy<Mutex<Option<(Instant, PublicIp)>>> = Lazy::new(|| Mutex::new(None));

/// Parse Cloudflare's `/cdn-cgi/trace` (`key=value` lines).
pub fn parse_trace(text: &str) -> Option<PublicIp> {
    let get = |k: &str| text.lines().find_map(|l| l.strip_prefix(&format!("{k}="))).map(|s| s.trim().to_string());
    Some(PublicIp { ip: get("ip")?, country: get("loc"), colo: get("colo"), fetched_ms: now_ms() })
}

async fn public_ip(ctx: &Ctx, force: bool) -> Option<PublicIp> {
    if !force {
        if let Some((t, ip)) = PUBLIC_IP.lock().as_ref() {
            if t.elapsed() < PUBLIC_IP_TTL {
                return Some(ip.clone());
            }
        }
    }
    for url in ["https://1.1.1.1/cdn-cgi/trace", "https://cloudflare.com/cdn-cgi/trace"] {
        let r = ctx.http().get(url).timeout(Duration::from_secs(6)).send().await;
        if let Ok(resp) = r {
            if let Ok(text) = resp.text().await {
                if let Some(ip) = parse_trace(&text) {
                    *PUBLIC_IP.lock() = Some((Instant::now(), ip.clone()));
                    return Some(ip);
                }
            }
        }
    }
    // Keep showing the stale value if we're briefly offline.
    PUBLIC_IP.lock().as_ref().map(|(_, ip)| ip.clone())
}

/// TCP handshake time to 1.1.1.1:443 (no ICMP needed, works unprivileged everywhere).
async fn tcp_latency(addr: SocketAddr) -> Option<f64> {
    let mut best: Option<f64> = None;
    for _ in 0..3 {
        let t = Instant::now();
        if let Ok(Ok(_s)) = tokio::time::timeout(Duration::from_secs(3), tokio::net::TcpStream::connect(addr)).await {
            let ms = t.elapsed().as_secs_f64() * 1000.0;
            best = Some(best.map_or(ms, |b: f64| b.min(ms)));
        }
    }
    best.map(|b| round(b, 1))
}

async fn build_status(ctx: &Ctx, force_ip: bool) -> Value {
    let ifaces = tokio::task::spawn_blocking(interfaces).await.unwrap_or_default();
    let (wifi, pip, latency) = tokio::join!(
        platform::wifi(),
        public_ip(ctx, force_ip),
        tcp_latency(SocketAddr::from(([1, 1, 1, 1], 443)))
    );
    let default = ifaces.iter().find(|i| i.default).or_else(|| ifaces.iter().find(|i| i.gateway.is_some()));
    let online = latency.is_some();
    json!({
        "online": online,
        "interfaces": ifaces,
        "default_interface": default.map(|d| d.name.clone()),
        "local_ip": default.and_then(|d| d.ipv4.first()).map(|s| s.split('/').next().unwrap_or(s).to_string()),
        "gateway": default.and_then(|d| d.gateway.clone()),
        "dns": default.map(|d| d.dns.clone()).unwrap_or_default(),
        "wifi": wifi,
        "ssid": wifi.as_ref().and_then(|w| w.ssid.clone()),
        "signal": wifi.as_ref().and_then(|w| w.signal),
        "public_ip": pip.as_ref().map(|p| p.ip.clone()),
        "public": pip,
        "latency_ms": latency,
        "ts": now_ms(),
    })
}

// ───────────────────────────── ping ─────────────────────────────

pub async fn ping(host: &str, count: u32) -> Result<PingResult, ApiError> {
    let host = host.trim();
    if !valid_host(host) {
        return Err(ApiError::bad("invalid host"));
    }
    let count = count.clamp(1, 20);
    let (prog, argv) = platform::ping_command(host, count);
    let argv: Vec<&str> = argv.iter().map(|s| s.as_str()).collect();
    let out = ao_core::cmd::run(&prog, &argv, Duration::from_secs(5 + count as u64 * 3)).await;
    let r = parse_ping(host, &format!("{}\n{}", out.stdout, out.stderr));
    if r.sent == 0 && r.times_ms.is_empty() {
        let msg = format!("{}{}", out.stdout.trim(), out.stderr.trim());
        return Err(ApiError::bad(if msg.is_empty() { "ping failed".to_string() } else { msg }));
    }
    Ok(r)
}

// ───────────────────────────── Wake-on-LAN ─────────────────────────────

pub fn wake(mac: &str, broadcast: Option<&str>, port: Option<u16>) -> Result<Value, ApiError> {
    let m = parse_mac(mac).ok_or_else(|| ApiError::bad("invalid MAC address"))?;
    let bcast: Ipv4Addr = match broadcast {
        Some(b) => b.parse().map_err(|_| ApiError::bad("invalid broadcast address"))?,
        None => Ipv4Addr::BROADCAST,
    };
    let port = port.unwrap_or(9);
    let pkt = magic_packet(&m);
    let sock = UdpSocket::bind(("0.0.0.0", 0)).map_err(ApiError::from)?;
    sock.set_broadcast(true).map_err(ApiError::from)?;
    // Send a few times on the usual ports; WoL is fire-and-forget UDP.
    for p in [port, if port == 9 { 7 } else { 9 }] {
        for _ in 0..3 {
            sock.send_to(&pkt, (bcast, p)).map_err(ApiError::from)?;
        }
    }
    Ok(json!({ "ok": true, "mac": fmt_mac(&m), "broadcast": bcast.to_string(), "port": port }))
}

// ───────────────────────────── speed test ─────────────────────────────

#[derive(Debug, Clone, Serialize, Default)]
pub struct SpeedState {
    pub running: bool,
    /// idle | ping | down | up | done | error
    pub phase: String,
    pub ping_ms: Option<f64>,
    pub jitter_ms: Option<f64>,
    pub down_mbps: Option<f64>,
    pub up_mbps: Option<f64>,
    /// 0-1 overall.
    pub progress: f64,
    pub server: Option<String>,
    pub error: Option<String>,
    pub started_ms: Option<i64>,
    pub finished_ms: Option<i64>,
    /// `manual` (Run test / POST) or `scheduled` (run as an action, e.g. the nightly automation).
    pub trigger: Option<&'static str>,
}

static SPEED: Lazy<Mutex<SpeedState>> = Lazy::new(|| Mutex::new(SpeedState { phase: "idle".into(), ..Default::default() }));
static SPEED_RUNNING: AtomicBool = AtomicBool::new(false);
/// Set by `/network/speedtest/cancel`; checked by the transfer workers.
static SPEED_CANCEL: AtomicBool = AtomicBool::new(false);
static SPEED_TASK: Lazy<Mutex<Option<tokio::task::AbortHandle>>> = Lazy::new(|| Mutex::new(None));

fn speed_update(ctx: &Ctx, f: impl FnOnce(&mut SpeedState)) {
    let v = {
        let mut s = SPEED.lock();
        f(&mut s);
        s.clone()
    };
    ctx.hub().publish("network.speedtest", &v);
}

fn speed_client() -> Result<reqwest::Client, ApiError> {
    reqwest::Client::builder()
        .user_agent("AlwaysOn/1.0 speedtest")
        .connect_timeout(Duration::from_secs(5))
        .pool_max_idle_per_host(8)
        .build()
        .map_err(ApiError::from)
}

async fn speed_ping(client: &reqwest::Client) -> Result<(f64, f64, Option<String>), ApiError> {
    let mut samples = Vec::new();
    let mut colo = None;
    for i in 0..10 {
        let t = Instant::now();
        let resp = client
            .get(format!("{SPEED_HOST}/__down?bytes=0"))
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .map_err(|e| ApiError::internal(format!("speed test server unreachable: {e}")))?;
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        if colo.is_none() {
            colo = ["cf-meta-colo", "colo"]
                .iter()
                .find_map(|h| resp.headers().get(*h).and_then(|v| v.to_str().ok()).map(|s| s.to_string()));
        }
        let _ = resp.bytes().await;
        // First request includes TCP+TLS setup.
        if i > 0 {
            samples.push(ms);
        }
    }
    samples.sort_by(|a, b| a.total_cmp(b));
    let median = samples[samples.len() / 2];
    let jitter = samples.windows(2).map(|w| (w[1] - w[0]).abs()).sum::<f64>() / (samples.len() - 1).max(1) as f64;
    Ok((round(median, 1), round(jitter, 1), colo))
}

/// Run `streams` parallel workers for `dur`, each looping `job` and adding transferred bytes.
async fn measure<F, Fut>(dur: Duration, streams: usize, ctx: &Ctx, phase: &'static str, base: f64, span: f64, job: F) -> f64
where
    F: Fn(Arc<AtomicU64>) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let bytes = Arc::new(AtomicU64::new(0));
    let job = Arc::new(job);
    let deadline = Instant::now() + dur;
    let mut handles = Vec::new();
    for _ in 0..streams {
        let b = bytes.clone();
        let job = job.clone();
        handles.push(tokio::spawn(async move {
            while Instant::now() < deadline && !SPEED_CANCEL.load(Ordering::Relaxed) {
                job(b.clone()).await;
            }
        }));
    }
    let start = Instant::now();
    // Ignore the TCP slow-start ramp: measure from 1.5 s in.
    let warm = Duration::from_millis(1500);
    let mut warm_bytes = None::<(Instant, u64)>;
    let mut mbps = 0.0;
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(400)).await;
        let el = start.elapsed();
        let total = bytes.load(Ordering::Relaxed);
        if el >= warm && warm_bytes.is_none() {
            warm_bytes = Some((Instant::now(), total));
        }
        mbps = match warm_bytes {
            Some((t0, b0)) if t0.elapsed().as_secs_f64() > 0.3 => (total - b0) as f64 * 8.0 / t0.elapsed().as_secs_f64() / 1e6,
            _ => total as f64 * 8.0 / el.as_secs_f64().max(0.1) / 1e6,
        };
        let p = (el.as_secs_f64() / dur.as_secs_f64()).min(1.0);
        let m = round(mbps, 1);
        speed_update(ctx, |s| {
            s.progress = round(base + span * p, 3);
            if phase == "down" {
                s.down_mbps = Some(m);
            } else {
                s.up_mbps = Some(m);
            }
        });
    }
    for h in handles {
        h.abort();
    }
    round(mbps, 1)
}

async fn run_speedtest(ctx: Ctx) {
    let res: Result<(), ApiError> = async {
        let client = speed_client()?;
        speed_update(&ctx, |s| {
            let trigger = s.trigger;
            *s = SpeedState { running: true, phase: "ping".into(), started_ms: Some(now_ms()), trigger, ..Default::default() };
        });
        let (ping, jitter, colo) = speed_ping(&client).await?;
        speed_update(&ctx, |s| {
            s.ping_ms = Some(ping);
            s.jitter_ms = Some(jitter);
            s.server = colo.clone().map(|c| format!("Cloudflare {c}"));
            s.phase = "down".into();
            s.progress = 0.1;
        });

        let c = client.clone();
        let down = measure(Duration::from_secs(10), 6, &ctx, "down", 0.1, 0.5, move |bytes| {
            let c = c.clone();
            async move {
                let Ok(mut resp) = c.get(format!("{SPEED_HOST}/__down?bytes=50000000")).timeout(Duration::from_secs(15)).send().await else {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    return;
                };
                while let Ok(Some(chunk)) = resp.chunk().await {
                    bytes.fetch_add(chunk.len() as u64, Ordering::Relaxed);
                }
            }
        })
        .await;
        speed_update(&ctx, |s| {
            s.down_mbps = Some(down);
            s.phase = "up".into();
            s.progress = 0.6;
        });

        let payload = bytes::Bytes::from(vec![0u8; 4 * 1024 * 1024]);
        let c = client.clone();
        let up = measure(Duration::from_secs(8), 4, &ctx, "up", 0.6, 0.4, move |bytes| {
            let c = c.clone();
            let body = payload.clone();
            async move {
                let len = body.len() as u64;
                match c
                    .post(format!("{SPEED_HOST}/__up"))
                    .header("content-type", "application/octet-stream")
                    .body(body)
                    .timeout(Duration::from_secs(15))
                    .send()
                    .await
                {
                    Ok(_) => {
                        bytes.fetch_add(len, Ordering::Relaxed);
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
                }
            }
        })
        .await;
        speed_update(&ctx, |s| {
            s.up_mbps = Some(up);
            s.phase = "done".into();
            s.progress = 1.0;
            s.running = false;
            s.finished_ms = Some(now_ms());
        });
        crate::netextra::record_speed(&SPEED.lock().clone());
        ctx.timeline().success("network", format!("Speed test: ↓ {down} Mbps  ↑ {up} Mbps  ping {ping} ms"));
        Ok(())
    }
    .await;
    if let Err(e) = res {
        speed_update(&ctx, |s| {
            s.phase = "error".into();
            s.error = Some(e.to_string());
            s.running = false;
            s.finished_ms = Some(now_ms());
        });
        ctx.timeline().warn("network", format!("Speed test failed: {e}"));
    }
    SPEED_RUNNING.store(false, Ordering::SeqCst);
}

pub fn start_speedtest(ctx: &Ctx, trigger: &'static str) -> Result<Value, ApiError> {
    if SPEED_RUNNING.swap(true, Ordering::SeqCst) {
        return Err(ApiError::Conflict("a speed test is already running".into()));
    }
    {
        let mut s = SPEED.lock();
        *s = SpeedState { running: true, phase: "ping".into(), started_ms: Some(now_ms()), trigger: Some(trigger), ..Default::default() };
    }
    SPEED_CANCEL.store(false, Ordering::SeqCst);
    let h = tokio::spawn(run_speedtest(ctx.clone()));
    *SPEED_TASK.lock() = Some(h.abort_handle());
    Ok(json!({ "ok": true, "started": true, "topic": "network.speedtest" }))
}

/// Stop a running speed test. Partial results are kept; phase goes back to `idle` with
/// `error: "cancelled"`.
pub fn cancel_speedtest(ctx: &Ctx) -> Value {
    if !SPEED_RUNNING.load(Ordering::SeqCst) {
        return json!({ "ok": true, "cancelled": false });
    }
    SPEED_CANCEL.store(true, Ordering::SeqCst);
    if let Some(h) = SPEED_TASK.lock().take() {
        h.abort();
    }
    speed_update(ctx, |s| {
        s.running = false;
        s.phase = "idle".into();
        s.error = Some("cancelled".into());
        s.finished_ms = Some(now_ms());
    });
    SPEED_RUNNING.store(false, Ordering::SeqCst);
    ctx.timeline().info("network", "Speed test cancelled");
    json!({ "ok": true, "cancelled": true })
}

// ───────────────────────────── HTTP ─────────────────────────────

#[derive(Deserialize)]
struct PingBody {
    host: String,
    count: Option<u32>,
}

#[derive(Deserialize)]
struct WolBody {
    mac: String,
    broadcast: Option<String>,
    port: Option<u16>,
}

async fn get_network(State(ctx): State<Ctx>) -> Json<Value> {
    let v = build_status(&ctx, false).await;
    ctx.hub().publish("network", &v);
    Json(v)
}

async fn post_ping(Json(b): Json<PingBody>) -> ApiResult<Json<PingResult>> {
    Ok(Json(ping(&b.host, b.count.unwrap_or(4)).await?))
}

async fn get_devices() -> Json<Value> {
    let mut list = platform::arp_table().await;
    list.sort_by_key(|e| e.ip.parse::<IpAddr>().ok());
    list.dedup_by(|a, b| a.ip == b.ip && a.mac == b.mac);
    list.truncate(256);
    let names = futures::future::join_all(list.iter().map(|e| {
        let ip = e.ip.parse::<IpAddr>().ok();
        async move {
            match ip {
                Some(ip) => hostname_for(ip, Duration::from_millis(2500)).await,
                None => None,
            }
        }
    }))
    .await;
    let devices: Vec<LanDevice> = list
        .into_iter()
        .zip(names)
        .map(|(entry, hostname)| {
            let vendor = mac_vendor(&entry.mac);
            let wakeable = mac_wakeable(&entry.mac);
            LanDevice { entry, hostname, vendor, wakeable }
        })
        .collect();
    Json(json!({ "devices": devices }))
}

async fn post_wol(State(ctx): State<Ctx>, Json(b): Json<WolBody>) -> ApiResult<Json<Value>> {
    let v = wake(&b.mac, b.broadcast.as_deref(), b.port)?;
    ctx.timeline().info("network", format!("Wake-on-LAN sent to {}", v["mac"].as_str().unwrap_or("")));
    Ok(Json(v))
}

#[derive(Deserialize, Default)]
struct SpeedBody {
    trigger: Option<String>,
}

fn speed_trigger(t: Option<&str>, default: &'static str) -> &'static str {
    match t {
        Some("scheduled") => "scheduled",
        Some("manual") => "manual",
        _ => default,
    }
}

async fn post_speedtest(State(ctx): State<Ctx>, body: Option<Json<SpeedBody>>) -> ApiResult<Json<Value>> {
    let b = body.map(|Json(b)| b).unwrap_or_default();
    Ok(Json(start_speedtest(&ctx, speed_trigger(b.trigger.as_deref(), "manual"))?))
}

async fn get_speedtest() -> Json<SpeedState> {
    Json(SPEED.lock().clone())
}

async fn post_speedtest_cancel(State(ctx): State<Ctx>) -> Json<Value> {
    Json(cancel_speedtest(&ctx))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/network", get(get_network))
        .route("/network/ping", post(post_ping))
        .route("/network/devices", get(get_devices))
        .route("/network/wol", post(post_wol))
        .route("/network/speedtest", get(get_speedtest).post(post_speedtest))
        .route("/network/speedtest/cancel", post(post_speedtest_cancel))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("network", true);
    ctx.set_cap("speedtest", true);
    ctx.set_cap("wol", true);
    let a = ctx.actions();
    a.register(
        spec("network.wol", "Wake a device on the LAN (Wake-on-LAN)")
            .args(json!({"mac": "aa:bb:cc:dd:ee:ff", "broadcast": "IPv4 broadcast (optional)", "port": "UDP port (optional, 9)"})),
        |ctx, v| async move {
            let b: WolBody = args(v)?;
            let r = wake(&b.mac, b.broadcast.as_deref(), b.port)?;
            ctx.timeline().info("network", format!("Wake-on-LAN sent to {}", r["mac"].as_str().unwrap_or("")));
            Ok(r)
        },
    );
    a.register(spec("network.ping", "Ping a host from the PC").args(json!({"host": "string", "count": "1-20 (optional)"})), |_ctx, v| async move {
        let b: PingBody = args(v)?;
        Ok(serde_json::to_value(ping(&b.host, b.count.unwrap_or(4)).await?)?)
    });
    a.register(
        spec("network.speedtest", "Run an internet speed test (Cloudflare)")
            .args(json!({ "trigger": "scheduled|manual (optional; default scheduled — actions are usually automations)" })),
        |ctx, v| async move { start_speedtest(&ctx, speed_trigger(v.get("trigger").and_then(Value::as_str), "scheduled")) },
    );
    a.register(spec("network.speedtest_cancel", "Cancel a running speed test"), |ctx, _v| async move { Ok(cancel_speedtest(&ctx)) });

    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut tick: u64 = 0;
        loop {
            let active = ctx.hub().receiver_count() > 0;
            // 15 s while watched, 60 s otherwise.
            if active || tick % 4 == 0 {
                let v = build_status(&ctx, false).await;
                ctx.hub().publish("network", &v);
            }
            tick = tick.wrapping_add(1);
            tokio::time::sleep(Duration::from_secs(15)).await;
        }
    });
}

/// Current (rx, tx) bytes/s of one process, when per-app network accounting is available.
pub fn app_rates_for_pid(pid: u32) -> Option<(u64, u64)> {
    crate::netextra::app_rates_for_pid(pid)
}

#[cfg(test)]
mod tests {
    #[test]
    fn wakeable_macs() {
        assert_eq!(super::mac_wakeable("da:a1:19:00:00:01"), Some(false)); // locally administered
        assert_eq!(super::mac_wakeable("01:00:5e:00:00:fb"), Some(false)); // multicast
        assert_eq!(super::mac_wakeable("bc:24:11:aa:bb:cc"), None);
        assert_eq!(super::mac_wakeable(""), None);
    }

    use super::*;

    const NETSH: &str = r#"
There is 1 interface on the system:

    Name                   : Wi-Fi
    Description            : MediaTek Wi-Fi 6E MT7922 (RZ616) 160MHz Wireless LAN Card
    GUID                   : 6b1c0d1e-0000-0000-0000-000000000000
    Physical address       : 14:ac:60:11:22:33
    Interface type         : Primary
    State                  : connected
    SSID                   : Home Net 5G
    AP BSSID               : A4:2B:B0:AA:BB:CC
    Band                   : 5 GHz
    Channel                : 149
    Network type           : Infrastructure
    Radio type             : 802.11ax
    Authentication         : WPA2-Personal
    Cipher                 : CCMP
    Connection mode        : Auto Connect
    Receive rate (Mbps)    : 1201
    Transmit rate (Mbps)   : 960.5
    Signal                 : 88%
    Profile                : Home Net 5G
    QoS MSCS Configured         : 0

    Hosted network status  : Not available
"#;

    #[test]
    fn netsh_connected() {
        let w = parse_netsh_wlan(NETSH).unwrap();
        assert_eq!(w.ssid.as_deref(), Some("Home Net 5G"));
        assert_eq!(w.bssid.as_deref(), Some("a4:2b:b0:aa:bb:cc"));
        assert_eq!(w.signal, Some(88));
        assert_eq!(w.channel, Some(149));
        assert_eq!(w.band.as_deref(), Some("5 GHz"));
        assert_eq!(w.radio.as_deref(), Some("802.11ax"));
        assert_eq!(w.rx_mbps, Some(1201.0));
        assert_eq!(w.tx_mbps, Some(960.5));
        assert_eq!(w.state.as_deref(), Some("connected"));
        assert_eq!(w.interface.as_deref(), Some("Wi-Fi"));
        assert_eq!(w.auth.as_deref(), Some("WPA2-Personal"));
    }

    #[test]
    fn netsh_old_bssid_and_disconnected() {
        let t = "    Name : Wi-Fi\n    State : disconnected\n\n    Name : Wi-Fi 2\n    State : connected\n    SSID : Cafe\n    BSSID : 00:11:22:33:44:55\n    Signal : 40%\n";
        let w = parse_netsh_wlan(t).unwrap();
        assert_eq!(w.interface.as_deref(), Some("Wi-Fi 2"));
        assert_eq!(w.ssid.as_deref(), Some("Cafe"));
        assert_eq!(w.bssid.as_deref(), Some("00:11:22:33:44:55"));
        assert_eq!(w.signal, Some(40));
        let w = parse_netsh_wlan("    Name : Wi-Fi\n    State : disconnected\n").unwrap();
        assert_eq!(w.ssid, None);
        assert!(parse_netsh_wlan("The Wireless AutoConfig Service (wlansvc) is not running.").is_none());
    }

    #[test]
    fn nmcli() {
        let t = "no:Other:40:11\\:22\\:33\\:44\\:55\\:66:6:130 Mbit/s:WPA2\nyes:My\\:Net:78:AA\\:BB\\:CC\\:DD\\:EE\\:FF:36:270 Mbit/s:WPA2 WPA3\n";
        let w = parse_nmcli_wifi(t).unwrap();
        assert_eq!(w.ssid.as_deref(), Some("My:Net"));
        assert_eq!(w.signal, Some(78));
        assert_eq!(w.bssid.as_deref(), Some("aa:bb:cc:dd:ee:ff"));
        assert_eq!(w.channel, Some(36));
        assert_eq!(w.band.as_deref(), Some("5 GHz"));
        assert_eq!(w.rx_mbps, Some(270.0));
    }

    #[test]
    fn arp_windows() {
        let t = "\nInterface: 192.168.1.23 --- 0x12\n  Internet Address      Physical Address      Type\n  192.168.1.1           a4-2b-b0-aa-bb-cc     dynamic\n  192.168.1.40          00-11-22-33-44-55     dynamic\n  192.168.1.255         ff-ff-ff-ff-ff-ff     static\n  224.0.0.22            01-00-5e-00-00-16     static\n";
        let v = parse_arp_windows(t);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].ip, "192.168.1.1");
        assert_eq!(v[0].mac, "a4:2b:b0:aa:bb:cc");
        assert_eq!(v[0].iface.as_deref(), Some("192.168.1.23"));
    }

    #[test]
    fn ip_neigh_and_bsd() {
        let t = "192.168.1.1 dev eth0 lladdr a4:2b:b0:aa:bb:cc REACHABLE\n192.168.1.9 dev eth0 FAILED\nfe80::1 dev eth0 lladdr a4:2b:b0:aa:bb:cc router STALE\n";
        let v = parse_ip_neigh(t);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].kind, "reachable");
        assert_eq!(v[1].ip, "fe80::1");
        let t = "? (192.168.1.1) at a4:2b:b0:a:b:c on en0 ifscope [ethernet]\n? (192.168.1.7) at (incomplete) on en0 ifscope [ethernet]\n";
        let v = parse_arp_bsd(t);
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].mac, "a4:2b:b0:0a:0b:0c");
        assert_eq!(v[0].iface.as_deref(), Some("en0"));
    }

    #[test]
    fn ping_windows() {
        let t = "\nPinging 1.1.1.1 with 32 bytes of data:\nReply from 1.1.1.1: bytes=32 time=12ms TTL=57\nReply from 1.1.1.1: bytes=32 time<1ms TTL=57\nRequest timed out.\n\nPing statistics for 1.1.1.1:\n    Packets: Sent = 3, Received = 2, Lost = 1 (33% loss),\n";
        let r = parse_ping("1.1.1.1", t);
        assert_eq!(r.sent, 3);
        assert_eq!(r.received, 2);
        assert_eq!(r.times_ms, vec![12.0, 1.0]);
        assert_eq!(r.loss_pct, 33.3);
        assert_eq!(r.ip.as_deref(), Some("1.1.1.1"));
        let r = parse_ping("google.com", "Pinging google.com [142.250.72.14] with 32 bytes of data:\nReply from 142.250.72.14: bytes=32 time=9ms TTL=117\n");
        assert_eq!(r.ip.as_deref(), Some("142.250.72.14"));
        assert_eq!((r.sent, r.received), (1, 1));
    }

    #[test]
    fn ping_linux() {
        let t = "PING google.com (142.250.72.14) 56(84) bytes of data.\n64 bytes from x (142.250.72.14): icmp_seq=1 ttl=117 time=10.4 ms\n64 bytes from x (142.250.72.14): icmp_seq=2 ttl=117 time=11.6 ms\n\n--- google.com ping statistics ---\n2 packets transmitted, 2 received, 0% packet loss, time 1001ms\n";
        let r = parse_ping("google.com", t);
        assert_eq!(r.sent, 2);
        assert_eq!(r.received, 2);
        assert_eq!(r.avg_ms, Some(11.0));
        assert_eq!(r.ip.as_deref(), Some("142.250.72.14"));
        assert_eq!(r.loss_pct, 0.0);
        let mac = "2 packets transmitted, 0 packets received, 100.0% packet loss";
        let r = parse_ping("x", mac);
        assert_eq!((r.sent, r.received, r.loss_pct), (2, 0, 100.0));
    }

    #[test]
    fn mac_and_magic() {
        assert_eq!(parse_mac("AA-BB-CC-DD-EE-FF"), Some([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]));
        assert_eq!(parse_mac("aabb.ccdd.eeff"), Some([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]));
        assert_eq!(parse_mac("aabbccddeeff"), Some([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]));
        assert_eq!(parse_mac("zz:bb:cc:dd:ee:ff"), None);
        assert_eq!(parse_mac("aa:bb:cc"), None);
        let p = magic_packet(&[1, 2, 3, 4, 5, 6]);
        assert_eq!(&p[..6], &[0xff; 6]);
        assert_eq!(&p[6..12], &[1, 2, 3, 4, 5, 6]);
        assert_eq!(&p[96..102], &[1, 2, 3, 4, 5, 6]);
    }

    #[test]
    fn vendors_and_getent() {
        assert_eq!(mac_vendor("DC-A6-32-01-02-03"), Some("Raspberry Pi"));
        assert_eq!(mac_vendor("00:15:5d:aa:bb:cc"), Some("Hyper-V"));
        assert_eq!(mac_vendor("52:54:00:12:34:56"), Some("QEMU/KVM"));
        assert_eq!(mac_vendor("da:11:22:33:44:55"), Some("Private"));
        assert_eq!(mac_vendor("00:00:01:02:03:04"), None);
        assert_eq!(mac_vendor("nonsense"), None);
        // Table is lower-case and well formed.
        for (p, _) in OUI {
            assert_eq!(p.len(), 8, "{p}");
            assert_eq!(*p, p.to_ascii_lowercase());
        }
        assert_eq!(parse_getent_hosts("192.168.1.1     router.lan router\n"), Some("router.lan".into()));
        assert_eq!(parse_getent_hosts(""), None);
        assert_eq!(parse_getent_hosts("10.0.0.2\n"), None);
    }

    #[test]
    fn hosts_and_trace() {
        assert!(valid_host("1.1.1.1"));
        assert!(valid_host("example.com"));
        assert!(valid_host("fe80::1%eth0"));
        assert!(!valid_host("-t"));
        assert!(!valid_host("a b"));
        assert!(!valid_host("a;rm"));
        let t = parse_trace("fl=1\nh=1.1.1.1\nip=203.0.113.9\nts=1\ncolo=SEA\nloc=US\n").unwrap();
        assert_eq!(t.ip, "203.0.113.9");
        assert_eq!(t.colo.as_deref(), Some("SEA"));
    }
}
