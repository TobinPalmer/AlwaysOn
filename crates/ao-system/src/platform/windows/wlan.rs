//! Wi-Fi on Windows: `netsh wlan` for interfaces / networks / profiles / connect, PowerShell
//! NetAdapter cmdlets for the adapter's admin state, other links and interface metrics.
//! See `crate::wifi`.
use std::time::Duration;

use ao_core::{ApiError, ApiResult};

use crate::wifi::{
    is_secure, netsh_location_blocked, netsh_radio_off, parse_adapters, parse_netsh_networks, parse_netsh_profiles, prefer_ethernet_of, profile_auth,
    profile_xml, WifiCurrent, WifiNetwork, WifiState, LOCATION_HINT,
};

const T: Duration = Duration::from_secs(10);

/// Adapter info for `crate::wifi::parse_adapters`.
const ADAPTERS_PS: &str = r#"$ErrorActionPreference='SilentlyContinue'
$all = @(Get-NetAdapter -Physical)
$w = $all | Where-Object { $_.NdisPhysicalMedium -eq 9 -or $_.PhysicalMediaType -match '802\.11' } | Select-Object -First 1
$e = @($all | Where-Object { $_.NdisPhysicalMedium -eq 14 -or $_.PhysicalMediaType -eq '802.3' })
$m = { param($a) $i = Get-NetIPInterface -InterfaceIndex $a.ifIndex -AddressFamily IPv4; [pscustomobject]@{ name = $a.Name; index = $a.ifIndex; status = [string]$a.Status; admin = [string]$a.AdminStatus; auto = [string]$i.AutomaticMetric; metric = $i.InterfaceMetric } }
$wi = $null; if ($w) { $wi = & $m $w }
$up = @($all | Where-Object { $_.Status -eq 'Up' -and (-not $w -or $_.ifIndex -ne $w.ifIndex) }).Count
ConvertTo-Json -Compress -Depth 4 -InputObject ([pscustomobject]@{ wifi = $wi; eth = @($e | ForEach-Object { & $m $_ }); other_up = $up })"#;

async fn netsh(args: &[&str]) -> String {
    let out = ao_core::cmd::run("netsh.exe", args, T).await;
    // netsh prints its errors on stdout.
    format!("{}{}", out.stdout, out.stderr)
}

pub async fn wifi_state() -> ApiResult<WifiState> {
    let (ifs, nets, profiles, ps) = tokio::join!(
        netsh(&["wlan", "show", "interfaces"]),
        netsh(&["wlan", "show", "networks", "mode=bssid"]),
        netsh(&["wlan", "show", "profiles"]),
        ao_core::cmd::powershell(ADAPTERS_PS, Duration::from_secs(15)),
    );
    let adapters = parse_adapters(&ps.stdout).unwrap_or_default();
    let info = crate::network::parse_netsh_wlan(&ifs);
    if adapters.wifi.is_none() && info.is_none() {
        return Err(ApiError::unsupported("this PC has no Wi-Fi adapter"));
    }
    let blocked = netsh_location_blocked(&ifs) || netsh_location_blocked(&nets);
    let radio_off = netsh_radio_off(&ifs);
    let admin_up = adapters.wifi.as_ref().map(|w| w.admin_up).unwrap_or(true);
    let current = info.as_ref().filter(|w| w.state.as_deref() == Some("connected")).and_then(|w| {
        Some(WifiCurrent {
            ssid: w.ssid.clone()?,
            bssid: w.bssid.clone(),
            signal_pct: w.signal.unwrap_or(0),
            band: w.band.clone().or_else(|| w.channel.map(|c| crate::wifi::band_for_channel(c).to_string())),
            channel: w.channel,
            link_mbps: match (w.rx_mbps, w.tx_mbps) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (a, b) => a.or(b),
            },
            secure: is_secure(w.auth.as_deref()),
            auth: w.auth.clone(),
        })
    });
    let mut st = WifiState {
        enabled: admin_up && !radio_off && info.is_some(),
        prefer_ethernet: prefer_ethernet_of(&adapters),
        interface: info.as_ref().and_then(|w| w.interface.clone()).or_else(|| adapters.wifi.as_ref().map(|w| w.name.clone())),
        current,
        networks: if blocked { Vec::new() } else { parse_netsh_networks(&nets) },
        scanned_ms: crate::util::now_ms(),
        scan_error: blocked.then(|| LOCATION_HINT.to_string()),
        known_profiles: parse_netsh_profiles(&profiles),
        other_link: ps.ok().then_some(adapters.other_up > 0),
        radio_off,
    };
    if !st.enabled {
        st.networks.clear();
        st.current = None;
    }
    st.finish();
    Ok(st)
}

/// `netsh` with `key="value"` arguments passed verbatim (netsh wants the quotes inside the
/// argument, which std's quoting wouldn't produce).
async fn netsh_raw(args: &[&str], quoted: &[(&str, &str)]) -> ao_core::cmd::Output {
    let mut c = ao_core::cmd::command("netsh.exe");
    c.args(args);
    for (k, v) in quoted {
        c.raw_arg(format!("{k}=\"{v}\""));
    }
    ao_core::cmd::run_cmd(c, Duration::from_secs(20)).await
}

fn wifi_iface(st: &WifiState) -> ApiResult<&str> {
    st.interface.as_deref().ok_or_else(|| ApiError::unsupported("this PC has no Wi-Fi adapter"))
}

async fn connected_to(ssid: &str) -> bool {
    let out = ao_core::cmd::run("netsh.exe", &["wlan", "show", "interfaces"], T).await;
    crate::network::parse_netsh_wlan(&out.stdout).is_some_and(|w| w.state.as_deref() == Some("connected") && w.ssid.as_deref() == Some(ssid))
}

pub async fn wifi_connect(st: &WifiState, ssid: &str, net: Option<&WifiNetwork>, password: Option<&str>, known: bool) -> ApiResult<()> {
    let iface = wifi_iface(st)?.to_string();
    let mut added = false;
    if !known || password.is_some() {
        let n = net.ok_or_else(|| ApiError::NotFound(format!("Can't see a network called {ssid}")))?;
        let auth = profile_auth(ssid, n.auth.as_deref())?;
        let xml = profile_xml(ssid, auth, n.encryption.as_deref(), password);
        let path = std::env::temp_dir().join(format!("ao-wlan-{}-{}.xml", std::process::id(), crate::util::now_ms()));
        std::fs::write(&path, xml)?;
        let p = path.display().to_string();
        let out = netsh_raw(&["wlan", "add", "profile"], &[("filename", &p), ("interface", &iface)]).await;
        let _ = std::fs::remove_file(&path);
        let text = format!("{}{}", out.stdout, out.stderr);
        if !out.ok() || !(text.to_ascii_lowercase().contains("is added") || text.to_ascii_lowercase().contains("is updated")) {
            return Err(ApiError::internal(format!("adding the Wi-Fi profile failed: {}", text.trim())));
        }
        added = !known;
    }
    let out = netsh_raw(&["wlan", "connect"], &[("name", ssid), ("ssid", ssid), ("interface", &iface)]).await;
    if !out.ok() {
        if added {
            let _ = netsh_raw(&["wlan", "delete", "profile"], &[("name", ssid), ("interface", &iface)]).await;
        }
        let text = format!("{}{}", out.stdout, out.stderr);
        return Err(ApiError::Conflict(format!("Couldn't join {ssid}: {}", text.trim())));
    }
    // `netsh wlan connect` only starts the attempt; wait for the association.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    while tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        if connected_to(ssid).await {
            return Ok(());
        }
    }
    if added {
        let _ = netsh_raw(&["wlan", "delete", "profile"], &[("name", ssid), ("interface", &iface)]).await;
    }
    if password.is_some() {
        Err(ApiError::bad(format!("Wrong password for {ssid}? The PC couldn't join it")))
    } else {
        Err(ApiError::Conflict(format!("The PC couldn't join {ssid}")))
    }
}

fn admin_error(out: &ao_core::cmd::Output, what: &str) -> ApiError {
    let text = format!("{}{}", out.stdout, out.stderr);
    let lc = text.to_ascii_lowercase();
    if lc.contains("elevation") || lc.contains("administrator") || lc.contains("access is denied") || lc.contains("permissiondenied") || lc.contains("access denied") {
        ApiError::bad(format!("{what} needs the agent to run as administrator"))
    } else {
        ApiError::internal(format!("{what} failed: {}", text.trim().lines().next().unwrap_or("")))
    }
}

pub async fn wifi_set_enabled(st: &WifiState, on: bool) -> ApiResult<()> {
    let iface = wifi_iface(st)?.to_string();
    if on && st.radio_off {
        return Err(ApiError::Conflict("Wi-Fi is switched off in Quick Settings (or airplane mode is on) on the PC; turn it on there".into()));
    }
    let mut c = ao_core::cmd::command("netsh.exe");
    c.args(["interface", "set", "interface"]).raw_arg(format!("name=\"{iface}\"")).arg(if on { "admin=enabled" } else { "admin=disabled" });
    let out = ao_core::cmd::run_cmd(c, Duration::from_secs(20)).await;
    let lc = out.stdout.to_ascii_lowercase();
    if !out.ok() || lc.contains("elevation") || lc.contains("failed") {
        return Err(admin_error(&out, "Turning the Wi-Fi adapter on or off"));
    }
    Ok(())
}

pub async fn wifi_prefer_ethernet(_st: &WifiState, on: bool) -> ApiResult<()> {
    let body = if on {
        "foreach ($x in $e) { Set-NetIPInterface -InterfaceIndex $x.ifIndex -AutomaticMetric Disabled -InterfaceMetric 5 -ErrorAction Stop }\n\
         if ($w) { Set-NetIPInterface -InterfaceIndex $w.ifIndex -AutomaticMetric Disabled -InterfaceMetric 50 -ErrorAction Stop }"
    } else {
        "foreach ($x in @($e) + @($w)) { if ($x) { Set-NetIPInterface -InterfaceIndex $x.ifIndex -AutomaticMetric Enabled -ErrorAction Stop } }"
    };
    let script = format!(
        "$ErrorActionPreference='Stop'\n\
         $all = @(Get-NetAdapter -Physical)\n\
         $w = $all | Where-Object {{ $_.NdisPhysicalMedium -eq 9 -or $_.PhysicalMediaType -match '802\\.11' }} | Select-Object -First 1\n\
         $e = @($all | Where-Object {{ $_.NdisPhysicalMedium -eq 14 -or $_.PhysicalMediaType -eq '802.3' }})\n\
         if ($e.Count -eq 0) {{ throw 'no Ethernet adapter' }}\n{body}"
    );
    let out = ao_core::cmd::powershell(&script, Duration::from_secs(20)).await;
    if !out.ok() {
        if out.stderr.contains("no Ethernet adapter") {
            return Err(ApiError::Conflict("This PC has no Ethernet adapter".into()));
        }
        return Err(admin_error(&out, "Changing interface metrics"));
    }
    Ok(())
}
