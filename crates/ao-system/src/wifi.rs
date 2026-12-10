//! Wi-Fi networks: `GET /network/wifi`, `POST /network/wifi/connect {ssid, password?}`,
//! `POST /network/wifi/enabled {on}`, `POST /network/wifi/prefs {prefer_ethernet}` and the
//! `wifi.connect` / `wifi.set_enabled` / `network.prefer_ethernet` actions.
//!
//! The platform layer (`platform::wifi_state` etc.) does the OS work: `netsh wlan` + PowerShell
//! NetAdapter cmdlets on Windows, `nmcli` on Linux, `networksetup` on macOS. This file holds the
//! shared types, validation, and the pure parsers / profile builder (unit-tested on every OS).
#![allow(dead_code)] // each platform uses only its own parsers
use ao_core::actions::spec;
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::platform;
use crate::util::args;

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct WifiCurrent {
    pub ssid: String,
    pub bssid: Option<String>,
    pub signal_pct: u8,
    pub band: Option<String>,
    pub channel: Option<u32>,
    pub link_mbps: Option<f64>,
    pub secure: bool,
    pub auth: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct WifiNetwork {
    pub ssid: String,
    pub signal_pct: u8,
    pub secure: bool,
    /// A saved profile exists (joins without a password).
    pub known: bool,
    pub band: Option<String>,
    pub auth: Option<String>,
    pub current: bool,
    /// Cipher (`CCMP`/`TKIP`/`None`…), needed to build a Windows profile.
    #[serde(skip)]
    pub encryption: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct WifiState {
    pub enabled: bool,
    /// `null` = no Ethernet adapter / not supported on this OS.
    pub prefer_ethernet: Option<bool>,
    pub interface: Option<String>,
    pub current: Option<WifiCurrent>,
    /// Sorted by signal, strongest first.
    pub networks: Vec<WifiNetwork>,
    pub scanned_ms: i64,
    /// Why `networks` is empty when the OS refused to scan (e.g. Windows 11 24H2 without
    /// Location access).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scan_error: Option<String>,
    /// Saved profile names.
    #[serde(skip)]
    pub known_profiles: Vec<String>,
    /// Another network link is up (Ethernet, tethering). `None` = can't tell.
    #[serde(skip)]
    pub other_link: Option<bool>,
    /// The radio is switched off in software (Quick Settings / airplane mode).
    #[serde(skip)]
    pub radio_off: bool,
}

impl WifiState {
    /// Mark `known` / `current` and sort strongest first.
    pub fn finish(&mut self) {
        let cur = self.current.as_ref().map(|c| c.ssid.clone());
        for n in &mut self.networks {
            n.known = self.known_profiles.iter().any(|p| p == &n.ssid);
            n.current = cur.as_deref() == Some(n.ssid.as_str());
        }
        self.networks.sort_by(|a, b| b.signal_pct.cmp(&a.signal_pct).then_with(|| a.ssid.cmp(&b.ssid)));
    }
}

// ───────────────────────────── pure helpers ─────────────────────────────

/// Band from a channel number when the OS doesn't report it (6 GHz can't be told apart by
/// channel alone, so this never says 6 GHz).
pub fn band_for_channel(ch: u32) -> &'static str {
    if ch <= 14 {
        "2.4 GHz"
    } else {
        "5 GHz"
    }
}

pub fn is_secure(auth: Option<&str>) -> bool {
    !matches!(auth.map(|a| a.trim().to_ascii_lowercase()).as_deref(), None | Some("") | Some("open") | Some("--") | Some("none"))
}

fn kv(line: &str) -> Option<(String, &str)> {
    let (k, v) = line.split_once(':')?;
    Some((k.trim().to_ascii_lowercase(), v.trim()))
}

/// Windows 11 24H2 refuses `netsh wlan` queries until Location access is allowed.
pub fn netsh_location_blocked(text: &str) -> bool {
    let t = text.to_ascii_lowercase();
    t.contains("location permission") || t.contains("privacy-location")
}

pub const LOCATION_HINT: &str = "Windows needs Location access to list Wi-Fi networks: on the PC, turn on Settings → Privacy & security → Location (and \"Let desktop apps access your location\")";

/// `netsh wlan show interfaces`: is the radio switched off in software?
pub fn netsh_radio_off(text: &str) -> bool {
    text.lines().any(|l| l.trim().eq_ignore_ascii_case("software off") || l.to_ascii_lowercase().contains(": software off"))
}

/// `netsh wlan show networks mode=bssid` (English). One entry per SSID (its strongest BSSID);
/// hidden networks (empty SSID) are skipped.
pub fn parse_netsh_networks(text: &str) -> Vec<WifiNetwork> {
    let mut out: Vec<WifiNetwork> = Vec::new();
    let mut cur: Option<WifiNetwork> = None;
    // The BSSID being read: (signal, band, channel).
    let mut bss: Option<(u8, Option<String>, Option<u32>)> = None;
    fn flush_bss(net: &mut Option<WifiNetwork>, bss: &mut Option<(u8, Option<String>, Option<u32>)>) {
        if let (Some(n), Some((sig, band, ch))) = (net.as_mut(), bss.take()) {
            if sig >= n.signal_pct || n.band.is_none() {
                if sig >= n.signal_pct {
                    n.signal_pct = sig;
                }
                n.band = band.or_else(|| ch.map(|c| band_for_channel(c).to_string())).or(n.band.take());
            }
        }
    }
    let push = |n: Option<WifiNetwork>, out: &mut Vec<WifiNetwork>| {
        if let Some(n) = n.filter(|n| !n.ssid.is_empty()) {
            match out.iter_mut().find(|o| o.ssid == n.ssid) {
                Some(o) if o.signal_pct >= n.signal_pct => {}
                Some(o) => *o = n,
                None => out.push(n),
            }
        }
    };
    for line in text.lines() {
        let Some((k, v)) = kv(line) else { continue };
        if k.starts_with("ssid ") || k == "ssid" {
            flush_bss(&mut cur, &mut bss);
            push(cur.take(), &mut out);
            cur = Some(WifiNetwork { ssid: v.to_string(), ..Default::default() });
            continue;
        }
        if cur.is_none() {
            continue;
        }
        if k.starts_with("bssid") {
            flush_bss(&mut cur, &mut bss);
            bss = Some((0, None, None));
            continue;
        }
        match (k.as_str(), bss.as_mut()) {
            ("authentication", _) => {
                let n = cur.as_mut().unwrap();
                n.auth = (!v.is_empty()).then(|| v.to_string());
                n.secure = is_secure(n.auth.as_deref());
            }
            ("encryption", _) => cur.as_mut().unwrap().encryption = (!v.is_empty()).then(|| v.to_string()),
            ("signal", Some(b)) => b.0 = v.trim_end_matches('%').trim().parse::<u8>().unwrap_or(0).min(100),
            ("band", Some(b)) => b.1 = (!v.is_empty()).then(|| v.to_string()),
            ("channel", Some(b)) => b.2 = v.parse().ok(),
            _ => {}
        }
    }
    flush_bss(&mut cur, &mut bss);
    push(cur.take(), &mut out);
    out
}

/// `netsh wlan show profiles`: `    All User Profile     : Name` / `    User Profile : Name`.
pub fn parse_netsh_profiles(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(kv)
        .filter(|(k, v)| k.ends_with("profile") && !v.is_empty() && !k.contains("policy"))
        .map(|(_, v)| v.to_string())
        .collect()
}

/// How to secure a new Windows WLAN profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProfileAuth {
    Open,
    Wpa2Psk,
    Wpa3Sae,
    WpaPsk,
}

/// Map netsh's `Authentication` (+ `Encryption`) to a profile type. Enterprise / WEP networks
/// can't be joined from the phone.
pub fn profile_auth(ssid: &str, auth: Option<&str>) -> ApiResult<ProfileAuth> {
    let a = auth.unwrap_or("").to_ascii_lowercase();
    if !is_secure(Some(&a)) {
        return Ok(ProfileAuth::Open);
    }
    if a.contains("enterprise") || a.contains("802.1x") {
        return Err(ApiError::bad(format!("{ssid} uses enterprise sign-in; join it once on the PC")));
    }
    if a.contains("wep") || a.contains("shared") {
        return Err(ApiError::bad(format!("{ssid} uses old WEP security, which AlwaysOn can't set up")));
    }
    if a.contains("wpa2") {
        // includes WPA2/WPA3 transition networks
        return Ok(ProfileAuth::Wpa2Psk);
    }
    if a.contains("wpa3") {
        return Ok(ProfileAuth::Wpa3Sae);
    }
    if a.contains("wpa") {
        return Ok(ProfileAuth::WpaPsk);
    }
    Err(ApiError::bad(format!("{ssid} uses {} security, which AlwaysOn can't set up", auth.unwrap_or("unknown"))))
}

/// WPA passphrase: 8–63 printable ASCII characters, or 64 hex digits.
pub fn check_passphrase(ssid: &str, pw: &str) -> ApiResult<()> {
    let ok = (8..=63).contains(&pw.len()) && pw.bytes().all(|b| (0x20..0x7f).contains(&b))
        || pw.len() == 64 && pw.bytes().all(|b| b.is_ascii_hexdigit());
    if ok {
        Ok(())
    } else {
        Err(ApiError::bad(format!("Wrong password for {ssid}: Wi-Fi passwords are 8–63 characters")))
    }
}

fn xml_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            '\'' => o.push_str("&apos;"),
            _ => o.push(c),
        }
    }
    o
}

/// A Windows WLAN profile (`netsh wlan add profile filename=…`).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn profile_xml(ssid: &str, auth: ProfileAuth, encryption: Option<&str>, password: Option<&str>) -> String {
    let hex: String = ssid.bytes().map(|b| format!("{b:02X}")).collect();
    let name = xml_escape(ssid);
    let (a, e) = match auth {
        ProfileAuth::Open => ("open", "none"),
        ProfileAuth::Wpa2Psk => ("WPA2PSK", "AES"),
        ProfileAuth::Wpa3Sae => ("WPA3SAE", "AES"),
        ProfileAuth::WpaPsk => ("WPAPSK", if encryption.is_some_and(|e| e.eq_ignore_ascii_case("tkip")) { "TKIP" } else { "AES" }),
    };
    let key = match (auth, password) {
        (ProfileAuth::Open, _) | (_, None) => String::new(),
        (_, Some(pw)) => {
            let kt = if pw.len() == 64 { "networkKey" } else { "passPhrase" };
            format!(
                "<sharedKey><keyType>{kt}</keyType><protected>false</protected><keyMaterial>{}</keyMaterial></sharedKey>",
                xml_escape(pw)
            )
        }
    };
    format!(
        r#"<?xml version="1.0"?>
<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">
<name>{name}</name>
<SSIDConfig><SSID><hex>{hex}</hex><name>{name}</name></SSID></SSIDConfig>
<connectionType>ESS</connectionType>
<connectionMode>auto</connectionMode>
<MSM><security><authEncryption><authentication>{a}</authentication><encryption>{e}</encryption><useOneX>false</useOneX></authEncryption>{key}</security></MSM>
</WLANProfile>
"#
    )
}

#[derive(Debug, Default, PartialEq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct Adapter {
    pub name: String,
    pub index: u32,
    pub up: bool,
    pub admin_up: bool,
    pub auto_metric: bool,
    pub metric: Option<u32>,
}

#[derive(Debug, Default, PartialEq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct Adapters {
    pub wifi: Option<Adapter>,
    pub eth: Vec<Adapter>,
    pub other_up: u32,
}

/// Output of the Windows adapter PowerShell query (`platform::windows::wlan`).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_adapters(json: &str) -> Option<Adapters> {
    let v: Value = serde_json::from_str(json.trim()).ok()?;
    let ad = |o: &Value| -> Option<Adapter> {
        let s = |k: &str| o.get(k).and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
        Some(Adapter {
            name: o.get("name")?.as_str()?.to_string(),
            index: o.get("index").and_then(Value::as_u64).unwrap_or(0) as u32,
            up: s("status") == "up",
            admin_up: s("admin") != "down",
            auto_metric: s("auto") != "disabled",
            metric: o.get("metric").and_then(Value::as_u64).map(|m| m as u32),
        })
    };
    let eth = match v.get("eth") {
        Some(Value::Array(a)) => a.iter().filter_map(ad).collect(),
        Some(o @ Value::Object(_)) => ad(o).into_iter().collect(),
        _ => Vec::new(),
    };
    Some(Adapters { wifi: v.get("wifi").and_then(ad), eth, other_up: v.get("other_up").and_then(Value::as_u64).unwrap_or(0) as u32 })
}

/// "Prefer Ethernet" = we pinned Ethernet's metric below Wi-Fi's (automatic metrics off).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn prefer_ethernet_of(a: &Adapters) -> Option<bool> {
    if a.eth.is_empty() {
        return None;
    }
    let w = a.wifi.as_ref()?;
    let wm = w.metric.unwrap_or(u32::MAX);
    Some(!w.auto_metric && a.eth.iter().any(|e| !e.auto_metric && e.metric.unwrap_or(u32::MAX) < wm))
}

/// Split an `nmcli -t` line on unescaped `:`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn nmcli_fields(line: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut esc = false;
    for ch in line.chars() {
        match (esc, ch) {
            (true, c) => {
                out.last_mut().unwrap().push(c);
                esc = false;
            }
            (false, '\\') => esc = true,
            (false, ':') => out.push(String::new()),
            (false, c) => out.last_mut().unwrap().push(c),
        }
    }
    out
}

/// `nmcli -t -f IN-USE,SSID,SIGNAL,SECURITY,CHAN,RATE,BSSID dev wifi list` → (networks, current).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_nmcli_networks(text: &str) -> (Vec<WifiNetwork>, Option<WifiCurrent>) {
    let mut nets: Vec<WifiNetwork> = Vec::new();
    let mut current = None;
    for line in text.lines() {
        let f = nmcli_fields(line);
        if f.len() < 7 || f[1].is_empty() {
            continue;
        }
        let signal = f[2].parse::<u8>().unwrap_or(0).min(100);
        let auth = (!f[3].is_empty() && f[3] != "--").then(|| f[3].clone());
        let ch: Option<u32> = f[4].parse().ok();
        let band = ch.map(|c| band_for_channel(c).to_string());
        let in_use = f[0] == "*";
        if in_use && current.is_none() {
            current = Some(WifiCurrent {
                ssid: f[1].clone(),
                bssid: (!f[6].is_empty()).then(|| f[6].to_ascii_lowercase()),
                signal_pct: signal,
                band: band.clone(),
                channel: ch,
                link_mbps: f[5].split_whitespace().next().and_then(|r| r.parse().ok()),
                secure: is_secure(auth.as_deref()),
                auth: auth.clone(),
            });
        }
        let n = WifiNetwork { ssid: f[1].clone(), signal_pct: signal, secure: is_secure(auth.as_deref()), band, auth, ..Default::default() };
        match nets.iter_mut().find(|o| o.ssid == n.ssid) {
            Some(o) if o.signal_pct >= n.signal_pct => {}
            Some(o) => *o = n,
            None => nets.push(n),
        }
    }
    (nets, current)
}

/// `nmcli -t -f NAME,TYPE connection show` → saved Wi-Fi connection names.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_nmcli_known(text: &str) -> Vec<String> {
    text.lines()
        .map(nmcli_fields)
        .filter(|f| f.len() >= 2 && (f[1] == "802-11-wireless" || f[1] == "wifi") && !f[0].is_empty())
        .map(|f| f[0].clone())
        .collect()
}

/// `nmcli -t -f DEVICE,TYPE,STATE dev` → (Wi-Fi device, another link connected).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_nmcli_devices(text: &str) -> (Option<String>, bool) {
    let mut wifi = None;
    let mut other = false;
    for f in text.lines().map(nmcli_fields) {
        if f.len() < 3 {
            continue;
        }
        if f[1] == "wifi" {
            wifi.get_or_insert_with(|| f[0].clone());
        } else if (f[1] == "ethernet" || f[1] == "gsm" || f[1] == "bt") && f[2] == "connected" {
            other = true;
        }
    }
    (wifi, other)
}

// ───────────────────────────── operations ─────────────────────────────

pub async fn connect(ctx: &Ctx, ssid: &str, password: Option<&str>) -> ApiResult<Value> {
    let ssid = ssid.trim();
    if ssid.is_empty() {
        return Err(ApiError::bad("ssid is required"));
    }
    if ssid.contains('"') || ssid.len() > 32 {
        return Err(ApiError::bad(format!("Can't join {ssid}: unsupported network name")));
    }
    let password = password.filter(|p| !p.is_empty());
    let st = platform::wifi_state().await?;
    if !st.enabled {
        return Err(ApiError::Conflict("Turn Wi-Fi on first".into()));
    }
    if st.current.as_ref().is_some_and(|c| c.ssid == ssid) && password.is_none() {
        return Ok(json!({ "ok": true, "ssid": ssid, "changed": false }));
    }
    let net = st.networks.iter().find(|n| n.ssid == ssid);
    let known = st.known_profiles.iter().any(|p| p == ssid);
    if net.is_none() && st.scan_error.is_none() {
        return Err(ApiError::NotFound(format!("Can't see a network called {ssid}")));
    }
    if !known {
        let Some(n) = net else {
            return Err(ApiError::Conflict(st.scan_error.clone().unwrap_or_else(|| format!("Can't see a network called {ssid}"))));
        };
        if n.secure && password.is_none() {
            return Err(ApiError::bad(format!("{ssid} needs a password")));
        }
    }
    if let (Some(pw), Some(n)) = (password, net) {
        if n.secure {
            check_passphrase(ssid, pw)?;
        }
    }
    platform::wifi_connect(&st, ssid, net, password, known).await?;
    ctx.timeline().info("network", format!("Joined Wi-Fi {ssid}"));
    Ok(json!({ "ok": true, "ssid": ssid, "changed": true }))
}

pub async fn set_enabled(ctx: &Ctx, on: bool) -> ApiResult<Value> {
    let st = platform::wifi_state().await?;
    if st.enabled == on {
        return Ok(json!({ "ok": true, "enabled": on }));
    }
    if !on && st.other_link != Some(true) {
        return Err(ApiError::Conflict(match st.other_link {
            Some(false) => "Wi-Fi is this PC's only connection; turning it off would take the PC offline".into(),
            _ => "Can't tell whether the PC has another connection, so Wi-Fi stays on (turning it off could take the PC offline)".into(),
        }));
    }
    platform::wifi_set_enabled(&st, on).await?;
    ctx.timeline().info("network", format!("Wi-Fi turned {}", if on { "on" } else { "off" }));
    Ok(json!({ "ok": true, "enabled": on }))
}

pub async fn prefer_ethernet(ctx: &Ctx, on: bool) -> ApiResult<Value> {
    let st = platform::wifi_state().await?;
    if st.prefer_ethernet.is_none() {
        return Err(ApiError::Conflict("This PC has no Ethernet adapter".into()));
    }
    platform::wifi_prefer_ethernet(&st, on).await?;
    ctx.timeline().info("network", if on { "Prefer Ethernet over Wi-Fi turned on" } else { "Prefer Ethernet over Wi-Fi turned off" });
    Ok(json!({ "ok": true, "prefer_ethernet": on }))
}

// ───────────────────────────── handlers ─────────────────────────────

async fn state_get(_: State<Ctx>) -> ApiResult<Json<WifiState>> {
    Ok(Json(platform::wifi_state().await?))
}

#[derive(Deserialize)]
struct ConnectBody {
    #[serde(default)]
    ssid: Option<String>,
    #[serde(default)]
    password: Option<String>,
}

async fn connect_post(State(ctx): State<Ctx>, Json(b): Json<ConnectBody>) -> ApiResult<Json<Value>> {
    Ok(Json(connect(&ctx, b.ssid.as_deref().unwrap_or(""), b.password.as_deref()).await?))
}

#[derive(Deserialize)]
struct OnBody {
    on: Option<bool>,
}

async fn enabled_post(State(ctx): State<Ctx>, Json(b): Json<OnBody>) -> ApiResult<Json<Value>> {
    let on = b.on.ok_or_else(|| ApiError::bad("on must be true or false"))?;
    Ok(Json(set_enabled(&ctx, on).await?))
}

#[derive(Deserialize)]
struct PrefsBody {
    prefer_ethernet: Option<bool>,
}

async fn prefs_post(State(ctx): State<Ctx>, Json(b): Json<PrefsBody>) -> ApiResult<Json<Value>> {
    let on = b.prefer_ethernet.ok_or_else(|| ApiError::bad("prefer_ethernet must be true or false"))?;
    Ok(Json(prefer_ethernet(&ctx, on).await?))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/network/wifi", get(state_get))
        .route("/network/wifi/connect", post(connect_post))
        .route("/network/wifi/enabled", post(enabled_post))
        .route("/network/wifi/prefs", post(prefs_post))
}

pub fn start(ctx: &Ctx) {
    let ok = cfg!(any(windows, target_os = "linux", target_os = "macos"));
    ctx.set_cap("wifi", ok);
    ctx.set_cap("wifi_control", ok);
    let a = ctx.actions();
    a.register(
        spec("wifi.connect", "Join a Wi-Fi network").args(json!({"ssid": "string", "password": "string?"})).danger(),
        |ctx, v| async move {
            #[derive(Deserialize)]
            struct A {
                ssid: String,
                #[serde(default)]
                password: Option<String>,
            }
            let a: A = args(v)?;
            connect(&ctx, &a.ssid, a.password.as_deref()).await
        },
    );
    a.register(spec("wifi.set_enabled", "Turn Wi-Fi on or off").args(json!({"on": "bool"})).danger(), |ctx, v| async move {
        #[derive(Deserialize)]
        struct A {
            on: bool,
        }
        let a: A = args(v)?;
        set_enabled(&ctx, a.on).await
    });
    a.register(
        spec("network.prefer_ethernet", "Prefer Ethernet over Wi-Fi when both are connected").args(json!({"on": "bool"})),
        |ctx, v| async move {
            #[derive(Deserialize)]
            struct A {
                #[serde(alias = "prefer_ethernet")]
                on: bool,
            }
            let a: A = args(v)?;
            prefer_ethernet(&ctx, a.on).await
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    const NETWORKS: &str = "
Interface name : Wi-Fi
There are 3 networks currently visible.

SSID 1 : HomeNet
    Network type            : Infrastructure
    Authentication          : WPA2-Personal
    Encryption              : CCMP
    BSSID 1                 : aa:bb:cc:dd:ee:01
         Signal             : 62%
         Radio type         : 802.11n
         Band               : 2.4 GHz
         Channel            : 6
         Basic rates (Mbps) : 1 2 5.5 11
    BSSID 2                 : aa:bb:cc:dd:ee:02
         Signal             : 91%
         Radio type         : 802.11ax
         Band               : 5 GHz
         Channel            : 36

SSID 2 : 
    Network type            : Infrastructure
    Authentication          : WPA2-Personal
    Encryption              : CCMP
    BSSID 1                 : aa:bb:cc:dd:ee:03
         Signal             : 40%

SSID 3 : xfinitywifi
    Network type            : Infrastructure
    Authentication          : Open
    Encryption              : None
    BSSID 1                 : 12:56:78:9a:bc:de
         Signal             : 27%
         Radio type         : 802.11n
         Channel            : 1

SSID 4 : Cafe: Guest
    Authentication          : WPA3-Personal
    Encryption              : GCMP-256
    BSSID 1                 : 12:56:78:9a:bc:df
         Signal             : 55%
         Band               : 6 GHz
         Channel            : 37
";

    #[test]
    fn netsh_networks() {
        let mut v = parse_netsh_networks(NETWORKS);
        assert_eq!(v.len(), 3, "{v:?}");
        let home = &v[0];
        assert_eq!(home.ssid, "HomeNet");
        assert_eq!(home.signal_pct, 91);
        assert_eq!(home.band.as_deref(), Some("5 GHz"));
        assert!(home.secure);
        assert_eq!(home.encryption.as_deref(), Some("CCMP"));
        let open = v.iter().find(|n| n.ssid == "xfinitywifi").unwrap();
        assert!(!open.secure);
        assert_eq!(open.band.as_deref(), Some("2.4 GHz"));
        let cafe = v.iter().find(|n| n.ssid == "Cafe: Guest").unwrap();
        assert_eq!(cafe.band.as_deref(), Some("6 GHz"));
        assert_eq!(cafe.auth.as_deref(), Some("WPA3-Personal"));

        let mut st = WifiState {
            networks: std::mem::take(&mut v),
            known_profiles: vec!["HomeNet".into()],
            current: Some(WifiCurrent { ssid: "HomeNet".into(), ..Default::default() }),
            ..Default::default()
        };
        st.finish();
        assert_eq!(st.networks.iter().map(|n| n.signal_pct).collect::<Vec<_>>(), vec![91, 55, 27]);
        assert!(st.networks[0].known && st.networks[0].current);
        assert!(!st.networks[1].known && !st.networks[1].current);
        assert!(parse_netsh_networks("").is_empty());
    }

    #[test]
    fn netsh_misc() {
        let profiles = "Profiles on interface Wi-Fi:\n\nGroup policy profiles (read only)\n---------------------------------\n    <None>\n\nUser profiles\n-------------\n    All User Profile     : HomeNet\n    All User Profile     : Cafe: Guest\n    User Profile         : Work\n";
        assert_eq!(parse_netsh_profiles(profiles), vec!["HomeNet", "Cafe: Guest", "Work"]);
        let blocked = "Network shell commands need location permission to access WLAN information. Turn on Location services on the Location page in Privacy & security settings.\n\nHere is the URI for the Location page in the Settings app:\n    ms-settings:privacy-location\n";
        assert!(netsh_location_blocked(blocked));
        assert!(!netsh_location_blocked(NETWORKS));
        let ifs = "    Name                   : Wi-Fi\n    State                  : disconnected\n    Radio status           : Hardware On\n                             Software Off\n";
        assert!(netsh_radio_off(ifs));
        assert!(!netsh_radio_off(&ifs.replace("Software Off", "Software On")));
        assert_eq!(band_for_channel(11), "2.4 GHz");
        assert_eq!(band_for_channel(149), "5 GHz");
        assert!(is_secure(Some("WPA2-Personal")));
        assert!(!is_secure(Some("Open")) && !is_secure(None) && !is_secure(Some("--")));
    }

    #[test]
    fn profiles_and_passwords() {
        assert_eq!(profile_auth("a", Some("Open")).unwrap(), ProfileAuth::Open);
        assert_eq!(profile_auth("a", Some("WPA2-Personal")).unwrap(), ProfileAuth::Wpa2Psk);
        assert_eq!(profile_auth("a", Some("WPA3-Personal")).unwrap(), ProfileAuth::Wpa3Sae);
        assert_eq!(profile_auth("a", Some("WPA-Personal")).unwrap(), ProfileAuth::WpaPsk);
        assert!(profile_auth("a", Some("WPA2-Enterprise")).is_err());
        assert!(profile_auth("a", Some("WEP")).is_err());
        assert!(check_passphrase("a", "hunter22").is_ok());
        assert!(check_passphrase("a", "short").is_err());
        assert!(check_passphrase("a", &"a".repeat(64)).is_ok());
        assert!(check_passphrase("a", &"z".repeat(64)).is_err());

        let x = profile_xml("Tom & Jerry's <Net>", ProfileAuth::Wpa2Psk, Some("CCMP"), Some("p&ss<word>"));
        assert!(x.contains("<name>Tom &amp; Jerry&apos;s &lt;Net&gt;</name>"), "{x}");
        assert!(x.contains("<hex>546F6D"), "{x}");
        assert!(x.contains("<authentication>WPA2PSK</authentication><encryption>AES</encryption>"));
        assert!(x.contains("<keyType>passPhrase</keyType>") && x.contains("<keyMaterial>p&amp;ss&lt;word&gt;</keyMaterial>"));
        let open = profile_xml("Cafe", ProfileAuth::Open, None, Some("ignored"));
        assert!(open.contains("<authentication>open</authentication><encryption>none</encryption>") && !open.contains("sharedKey"));
        assert!(profile_xml("w", ProfileAuth::WpaPsk, Some("TKIP"), Some("12345678")).contains("<encryption>TKIP</encryption>"));
    }

    #[test]
    fn nmcli() {
        let list = "*:HomeNet:91:WPA2:36:540 Mbit/s:AA\\:BB\\:CC\\:DD\\:EE\\:01\n :HomeNet:60:WPA2:6:130 Mbit/s:AA\\:BB\\:CC\\:DD\\:EE\\:02\n :xfinitywifi:27::1:65 Mbit/s:12\\:56\\:78\\:9A\\:BC\\:DE\n ::40:WPA2:11:65 Mbit/s:12\\:56\\:78\\:9A\\:BC\\:DF\n";
        let (nets, cur) = parse_nmcli_networks(list);
        assert_eq!(nets.len(), 2);
        assert_eq!(nets[0].signal_pct, 91);
        assert_eq!(nets[0].band.as_deref(), Some("5 GHz"));
        assert!(!nets[1].secure);
        let cur = cur.unwrap();
        assert_eq!(cur.ssid, "HomeNet");
        assert_eq!(cur.bssid.as_deref(), Some("aa:bb:cc:dd:ee:01"));
        assert_eq!(cur.link_mbps, Some(540.0));
        assert_eq!(parse_nmcli_known("HomeNet:802-11-wireless\nWired connection 1:802-3-ethernet\nlo:loopback\n"), vec!["HomeNet"]);
        assert_eq!(parse_nmcli_devices("wlp2s0:wifi:connected\nenp3s0:ethernet:unavailable\nlo:loopback:connected (externally)\n"), (Some("wlp2s0".into()), false));
        assert_eq!(parse_nmcli_devices("wlp2s0:wifi:disconnected\nenp3s0:ethernet:connected\n"), (Some("wlp2s0".into()), true));
    }

    #[test]
    fn adapters_json() {
        let j = r#"{"wifi":{"name":"Wi-Fi","index":12,"status":"Up","admin":"Up","auto":"Enabled","metric":35},"eth":[{"name":"Ethernet","index":7,"status":"Disconnected","admin":"Up","auto":"Disabled","metric":5}],"other_up":0}"#;
        let a = parse_adapters(j).unwrap();
        assert_eq!(a.wifi.as_ref().unwrap().name, "Wi-Fi");
        assert!(a.wifi.as_ref().unwrap().up && a.wifi.as_ref().unwrap().auto_metric);
        assert_eq!(a.eth.len(), 1);
        assert!(!a.eth[0].up && !a.eth[0].auto_metric);
        assert_eq!(a.other_up, 0);
        // Wi-Fi still on automatic → not "preferring" Ethernet.
        assert_eq!(prefer_ethernet_of(&a), Some(false));
        let j2 = j.replace(r#""auto":"Enabled","metric":35"#, r#""auto":"Disabled","metric":50"#);
        assert_eq!(prefer_ethernet_of(&parse_adapters(&j2).unwrap()), Some(true));
        let none = parse_adapters(r#"{"wifi":null,"eth":[],"other_up":2}"#).unwrap();
        assert_eq!(none.wifi, None);
        assert_eq!(prefer_ethernet_of(&none), None);
        assert_eq!(none.other_up, 2);
        assert!(parse_adapters("").is_none());
    }
}
