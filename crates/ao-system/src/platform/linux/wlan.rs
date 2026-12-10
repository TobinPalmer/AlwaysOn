//! Wi-Fi on Linux via NetworkManager's `nmcli`. See `crate::wifi`.
use std::time::Duration;

use ao_core::{ApiError, ApiResult};

use crate::wifi::{parse_nmcli_devices, parse_nmcli_known, parse_nmcli_networks, WifiNetwork, WifiState};

async fn nmcli(args: &[&str], secs: u64) -> ao_core::cmd::Output {
    ao_core::cmd::run("nmcli", args, Duration::from_secs(secs)).await
}

pub async fn wifi_state() -> ApiResult<WifiState> {
    if !ao_core::cmd::which("nmcli") {
        return Err(ApiError::unsupported("Wi-Fi control needs NetworkManager (nmcli)"));
    }
    let (radio, devs, list, known) = tokio::join!(
        nmcli(&["-t", "-f", "WIFI", "radio"], 8),
        nmcli(&["-t", "-f", "DEVICE,TYPE,STATE", "dev"], 8),
        nmcli(&["-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY,CHAN,RATE,BSSID", "dev", "wifi", "list"], 10),
        nmcli(&["-t", "-f", "NAME,TYPE", "connection", "show"], 8),
    );
    let (dev, other) = parse_nmcli_devices(&devs.stdout);
    let Some(dev) = dev else {
        return Err(ApiError::unsupported("this PC has no Wi-Fi adapter"));
    };
    let enabled = radio.stdout.trim() == "enabled";
    let (networks, current) = if enabled { parse_nmcli_networks(&list.stdout) } else { (Vec::new(), None) };
    let mut st = WifiState {
        enabled,
        prefer_ethernet: None,
        interface: Some(dev),
        current,
        networks,
        scanned_ms: crate::util::now_ms(),
        scan_error: None,
        known_profiles: parse_nmcli_known(&known.stdout),
        other_link: devs.ok().then_some(other),
        radio_off: !enabled,
    };
    st.finish();
    Ok(st)
}

pub async fn wifi_connect(st: &WifiState, ssid: &str, _net: Option<&WifiNetwork>, password: Option<&str>, known: bool) -> ApiResult<()> {
    let iface = st.interface.clone().unwrap_or_default();
    let out = if known && password.is_none() {
        nmcli(&["connection", "up", "id", ssid], 30).await
    } else {
        let mut a = vec!["dev", "wifi", "connect", ssid, "ifname", iface.as_str()];
        if let Some(pw) = password {
            a.extend(["password", pw]);
        }
        nmcli(&a, 30).await
    };
    if out.ok() {
        return Ok(());
    }
    let err = out.stderr.trim().to_string();
    let lc = err.to_ascii_lowercase();
    if lc.contains("secrets were required") || lc.contains("psk") {
        return Err(ApiError::bad(format!("Wrong password for {ssid}")));
    }
    if lc.contains("not authorized") || lc.contains("insufficient privileges") {
        return Err(ApiError::bad("NetworkManager refused: the agent's user isn't allowed to change Wi-Fi (polkit)"));
    }
    Err(ApiError::Conflict(format!("Couldn't join {ssid}: {err}")))
}

pub async fn wifi_set_enabled(_st: &WifiState, on: bool) -> ApiResult<()> {
    let out = nmcli(&["radio", "wifi", if on { "on" } else { "off" }], 10).await;
    if out.ok() {
        Ok(())
    } else {
        Err(ApiError::bad(format!("nmcli radio wifi: {}", out.stderr.trim())))
    }
}

pub async fn wifi_prefer_ethernet(_st: &WifiState, _on: bool) -> ApiResult<()> {
    Err(ApiError::unsupported("prefer Ethernet (NetworkManager already prefers wired links)"))
}
