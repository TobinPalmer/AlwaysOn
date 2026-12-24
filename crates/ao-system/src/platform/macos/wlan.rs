//! Wi-Fi on macOS via `networksetup` (minimal; unverified on hardware – see
//! docs/PORTING-MACOS.md). Nearby-network scanning isn't offered: the `airport` tool is gone on
//! macOS 14.4+ and CoreWLAN scans need Location permission. See `crate::wifi`.
use std::time::Duration;

use ao_core::{ApiError, ApiResult};

use crate::wifi::{is_secure, WifiCurrent, WifiNetwork, WifiState};

async fn ns(args: &[&str]) -> ao_core::cmd::Output {
    ao_core::cmd::run("networksetup", args, Duration::from_secs(20)).await
}

/// `networksetup -listpreferredwirelessnetworks en0`: a header line, then one tab-indented name per line.
pub fn parse_preferred(text: &str) -> Vec<String> {
    text.lines().skip(1).map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect()
}

async fn iface() -> ApiResult<String> {
    let ports = ns(&["-listallhardwareports"]).await;
    super::parse_wifi_device(&ports.stdout).ok_or_else(|| ApiError::unsupported("this Mac has no Wi-Fi adapter"))
}

pub async fn wifi_state() -> ApiResult<WifiState> {
    let dev = iface().await?;
    let power_args = ["-getairportpower", &dev];
    let pref_args = ["-listpreferredwirelessnetworks", &dev];
    let (power, pref, info) = tokio::join!(ns(&power_args), ns(&pref_args), super::wifi());
    let enabled = power.stdout.trim_end().ends_with("On");
    let current = info.filter(|_| enabled).and_then(|w| {
        Some(WifiCurrent {
            ssid: w.ssid.clone()?,
            bssid: w.bssid.clone(),
            signal_pct: w.signal.unwrap_or(0),
            band: w.band.clone(),
            channel: w.channel,
            link_mbps: w.tx_mbps.or(w.rx_mbps),
            secure: is_secure(w.auth.as_deref()),
            auth: w.auth.clone(),
        })
    });
    let mut st = WifiState {
        enabled,
        prefer_ethernet: None,
        interface: Some(dev),
        current,
        networks: Vec::new(),
        scanned_ms: crate::util::now_ms(),
        scan_error: Some("Listing nearby networks isn't available on macOS".into()),
        known_profiles: parse_preferred(&pref.stdout),
        other_link: None,
        radio_off: !enabled,
    };
    st.finish();
    Ok(st)
}

pub async fn wifi_connect(st: &WifiState, ssid: &str, _net: Option<&WifiNetwork>, password: Option<&str>, _known: bool) -> ApiResult<()> {
    let dev = st.interface.clone().unwrap_or_else(|| "en0".into());
    let mut a = vec!["-setairportnetwork", dev.as_str(), ssid];
    if let Some(pw) = password {
        a.push(pw);
    }
    let out = ns(&a).await;
    // networksetup exits 0 and prints the failure on stdout.
    let text = format!("{}{}", out.stdout, out.stderr);
    let lc = text.to_ascii_lowercase();
    if out.ok() && !(lc.contains("error") || lc.contains("failed") || lc.contains("could not")) {
        return Ok(());
    }
    if password.is_some() && lc.contains("failed to join") {
        return Err(ApiError::bad(format!("Wrong password for {ssid}? The Mac couldn't join it")));
    }
    Err(ApiError::Conflict(format!("Couldn't join {ssid}: {}", text.trim())))
}

pub async fn wifi_set_enabled(st: &WifiState, on: bool) -> ApiResult<()> {
    let dev = st.interface.clone().unwrap_or_else(|| "en0".into());
    let out = ns(&["-setairportpower", &dev, if on { "on" } else { "off" }]).await;
    if out.ok() && out.stdout.trim().is_empty() {
        Ok(())
    } else {
        Err(ApiError::bad(format!("networksetup: {}", format!("{}{}", out.stdout, out.stderr).trim())))
    }
}

pub async fn wifi_prefer_ethernet(_st: &WifiState, _on: bool) -> ApiResult<()> {
    Err(ApiError::unsupported("prefer Ethernet on macOS (set the service order in System Settings → Network)"))
}
