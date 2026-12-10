//! Windows: IPVanish / RAS VPN profiles via PowerShell (port of Zebar's ipvanish-status.ps1),
//! Bluetooth via PnP device properties, AirPods via the Zebar AirPods helper's status file.
use super::BtNode;
use ao_core::{cmd, ApiError};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Duration;

const VPN_STATUS: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$app = Join-Path $env:ProgramFiles 'IPVanish\VPN\IPVanish.exe'
$dataDir = Join-Path $env:LOCALAPPDATA 'IPVanish\VPN'
$installed = Test-Path -LiteralPath $app
$profiles = @(Get-VpnConnection) + @(Get-VpnConnection -AllUserConnection)
$profile = $profiles | Where-Object { $_.Name -eq 'IPVanish' } | Select-Object -First 1
$settings = Get-ChildItem -LiteralPath (Join-Path $dataDir 'Settings') -Filter 'appsettings_*.json' -File |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
$vpn = $null
if ($settings) { try { $vpn = (Get-Content -LiteralPath $settings.FullName -Raw -Encoding UTF8 | ConvertFrom-Json).vpn } catch {} }
$countryCode = [string]$vpn.lastConnectedCountry
if ($countryCode -notmatch '^[A-Z]{2}$') { $countryCode = '' }
$server = [string]$vpn.lastConnectedServer
if ($server -notmatch '^[a-z0-9-]+$') { $server = '' }
$matchesProfile = [bool]($server -and $profile.TunnelType -eq 'Ikev2' -and $profile.ServerAddress -eq "$server.vpn.ipvanish.com")
$viaProfile = $profile.ConnectionStatus -eq 'Connected'
$adapter = Get-NetAdapter -IncludeHidden | Where-Object {
    $_.Status -eq 'Up' -and ($_.InterfaceDescription -match '^IPVanish (Tap|DCO) Adapter' -or
    ($_.Name -match 'IPVanish' -and $_.InterfaceDescription -match 'WireGuard|Wintun'))
} | Select-Object -First 1
$connected = [bool]($viaProfile -or $adapter)
$country = $countryCode
$flag = $null
if ($countryCode) {
    $regionCode = if ($countryCode -eq 'UK') { 'GB' } else { $countryCode }
    try { $country = [Globalization.RegionInfo]::new($regionCode).EnglishName } catch {}
    $flagPath = Join-Path (Join-Path $dataDir 'Flags') $countryCode
    if (Test-Path -LiteralPath $flagPath -PathType Leaf) {
        $bytes = [IO.File]::ReadAllBytes($flagPath)
        if ($bytes.Length -ge 8 -and $bytes.Length -le 16000 -and [BitConverter]::ToString($bytes, 0, 8) -eq '89-50-4E-47-0D-0A-1A-0A') {
            $flag = [Convert]::ToBase64String($bytes)
        }
    }
}
# bytes through the tunnel interface (counters start when the interface comes up)
$traffic = $null
$ifName = if ($viaProfile) { 'IPVanish' } elseif ($adapter) { $adapter.Name } else { ($profiles | Where-Object { $_.ConnectionStatus -eq 'Connected' } | Select-Object -First 1).Name }
if ($ifName) {
    $ni = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.Name -eq $ifName -and $_.OperationalStatus -eq 'Up' } | Select-Object -First 1
    if ($ni) { $st = $ni.GetIPStatistics(); $traffic = [pscustomobject]@{ rx_bytes = [int64]$st.BytesReceived; tx_bytes = [int64]$st.BytesSent } }
}
$list = @($profiles | Where-Object { $_ } | ForEach-Object {
    [pscustomobject]@{ name = $_.Name; server = $_.ServerAddress; tunnel = [string]$_.TunnelType; status = [string]$_.ConnectionStatus; remember_credential = [bool]$_.RememberCredential }
})
[pscustomobject]@{
    ipvanish = [pscustomobject]@{
        installed = [bool]$installed
        connected = $connected
        protocol = if ($viaProfile) { 'ikev2' } elseif ($adapter) { if ($adapter.InterfaceDescription -match 'WireGuard|Wintun') { 'wireguard' } else { 'openvpn' } } else { $null }
        country = $country
        country_code = $countryCode
        server = $server
        flag_png_base64 = $flag
        requires_windows_dialog = -not [bool]$profile.RememberCredential
        can_reconnect = [bool]($matchesProfile -and -not $connected)
        can_disconnect = [bool]$viaProfile
    }
    profiles = $list
    traffic = $traffic
} | ConvertTo-Json -Compress -Depth 5
"#;

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

pub async fn vpn_status() -> Result<Value, ApiError> {
    let out = cmd::powershell(VPN_STATUS, Duration::from_secs(30)).await;
    if !out.ok() {
        return Err(ApiError::internal(format!("VPN status failed: {}", out.stderr.trim())));
    }
    serde_json::from_str(out.stdout.trim()).map_err(|e| ApiError::internal(format!("VPN status: bad JSON ({e})")))
}

/// Connect a RAS VPN profile (default: the IPVanish IKEv2 profile, like Zebar's reconnect button).
pub async fn vpn_connect(name: Option<&str>) -> Result<Value, ApiError> {
    let name = name.unwrap_or("IPVanish");
    let script = format!(
        r#"$ErrorActionPreference='SilentlyContinue'
$n = {n}
$p = @(Get-VpnConnection -Name $n) + @(Get-VpnConnection -Name $n -AllUserConnection) | Where-Object {{ $_ }} | Select-Object -First 1
if (-not $p) {{
  $app = Join-Path $env:ProgramFiles 'IPVanish\VPN\IPVanish.exe'
  if ($n -eq 'IPVanish' -and (Test-Path -LiteralPath $app)) {{ Start-Process -FilePath $app; @{{ ok = $true; message = 'Opened the IPVanish app (no Windows VPN profile to dial).' }} | ConvertTo-Json -Compress }}
  else {{ @{{ ok = $false; message = "No VPN profile named $n" }} | ConvertTo-Json -Compress }}
  exit 0
}}
if ($p.ConnectionStatus -eq 'Connected') {{ @{{ ok = $true; message = "$n is already connected." }} | ConvertTo-Json -Compress; exit 0 }}
if ($p.RememberCredential) {{
  $o = & (Join-Path $env:SystemRoot 'System32\rasdial.exe') $n 2>&1 | Out-String
  @{{ ok = ($LASTEXITCODE -eq 0); message = $o.Trim() }} | ConvertTo-Json -Compress
}} else {{
  Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\rasphone.exe') -ArgumentList '-d', $n
  @{{ ok = $true; message = 'Windows opened the connection dialog on the PC (credentials needed).' }} | ConvertTo-Json -Compress
}}"#,
        n = ps_quote(name)
    );
    ps_ok(&script, 90).await
}

pub async fn vpn_disconnect(name: Option<&str>) -> Result<Value, ApiError> {
    let name = name.unwrap_or("IPVanish");
    let script = format!(
        r#"$n = {n}
$o = & (Join-Path $env:SystemRoot 'System32\rasdial.exe') $n /disconnect 2>&1 | Out-String
if ($LASTEXITCODE -eq 0) {{ @{{ ok = $true; message = $o.Trim() }} | ConvertTo-Json -Compress }}
else {{ @{{ ok = $false; message = "Could not disconnect $n through Windows (if IPVanish uses OpenVPN/WireGuard, disconnect in the app). $($o.Trim())" }} | ConvertTo-Json -Compress }}"#,
        n = ps_quote(name)
    );
    ps_ok(&script, 30).await
}

pub async fn vpn_open_app() -> Result<Value, ApiError> {
    ps_ok(
        r#"$app = Join-Path $env:ProgramFiles 'IPVanish\VPN\IPVanish.exe'
if (Test-Path -LiteralPath $app) { Start-Process -FilePath $app; @{ ok = $true } | ConvertTo-Json -Compress } else { @{ ok = $false; message = 'IPVanish is not installed' } | ConvertTo-Json -Compress }"#,
        20,
    )
    .await
}

async fn ps_ok(script: &str, secs: u64) -> Result<Value, ApiError> {
    let out = cmd::powershell(script, Duration::from_secs(secs)).await;
    let v: Value = serde_json::from_str(out.stdout.trim()).map_err(|_| ApiError::internal(format!("PowerShell failed: {}", out.stderr.trim())))?;
    if v["ok"].as_bool() == Some(false) {
        return Err(ApiError::Conflict(v["message"].as_str().unwrap_or("failed").to_string()));
    }
    Ok(v)
}

const BT_DEVICES: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$kc = '{83DA6326-97A6-4088-9453-A1923F573B29} 15'
$kb = '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2'
$d = @(Get-PnpDevice | Where-Object { $_.InstanceId -match '^(BTHENUM|BTHLE|BTHLEDEVICE)\\' })
$props = @{}
if ($d.Count -gt 0) {
  Get-PnpDeviceProperty -InstanceId $d.InstanceId -KeyName $kc, $kb | ForEach-Object {
    if ($null -ne $_.Data) { $props["$($_.InstanceId)|$($_.KeyName)"] = $_.Data }
  }
}
# DEVPKEY_Bluetooth_LastConnectedTime (FILETIME). Queried per device node: batched
# Get-PnpDeviceProperty calls mis-pair this key with instance ids.
$kl = '{2BD67D8B-8BEB-48D5-87E0-6CDA3428040A} 11'
$last = @{}
foreach ($x in @($d | Where-Object { $_.InstanceId -match '^(BTHENUM|BTHLE)\\DEV_' })) {
  $p = Get-PnpDeviceProperty -InstanceId $x.InstanceId -KeyName $kl
  if ($p -and $p.Data -is [datetime]) { $last[$x.InstanceId] = ([DateTimeOffset]$p.Data).ToUnixTimeMilliseconds() }
}
ConvertTo-Json -Compress -InputObject @($d | ForEach-Object {
  [pscustomobject]@{ id = $_.InstanceId; name = [string]$_.FriendlyName; present = [bool]$_.Present
    connected = $props["$($_.InstanceId)|$kc"]; battery = $props["$($_.InstanceId)|$kb"]; last = $last[$_.InstanceId] }
})
"#;

pub async fn bt_nodes() -> Result<Vec<BtNode>, ApiError> {
    let out = cmd::powershell(BT_DEVICES, Duration::from_secs(45)).await;
    if !out.ok() {
        return Err(ApiError::internal(format!("Bluetooth query failed: {}", out.stderr.trim())));
    }
    let v: Value = serde_json::from_str(out.stdout.trim()).unwrap_or(Value::Array(vec![]));
    let arr = match v {
        Value::Array(a) => a,
        o @ Value::Object(_) => vec![o],
        _ => vec![],
    };
    Ok(arr
        .iter()
        .map(|n| BtNode {
            id: n["id"].as_str().unwrap_or_default().to_string(),
            name: n["name"].as_str().unwrap_or_default().to_string(),
            connected: n["connected"].as_bool(),
            battery: n["battery"].as_f64(),
            present: n["present"].as_bool().unwrap_or(false),
            last_connected_ms: n["last"].as_i64().filter(|t| *t > 0),
        })
        .collect())
}

/// Windows has no public API to (re)connect an already-paired classic/LE device: the
/// WinRT Bluetooth APIs only open GATT/RFCOMM channels and the audio profiles are owned
/// by the system. Toggling the PnP node or `BluetoothSetServiceState` needs admin and is
/// unreliable, so connect/disconnect is reported as unsupported (cap `bluetooth_connect`).
pub fn bt_can_connect() -> bool {
    false
}
pub async fn bt_connect(_address: &str, _on: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("Connecting Bluetooth devices isn't possible from AlwaysOn on Windows; use the Bluetooth settings"))
}

fn local_appdata() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).or_else(dirs::data_local_dir)
}

/// Latest AirPods snapshot written by the Zebar AirPods helper (valid for 15 s).
pub fn airpods_status() -> Option<Value> {
    let f = local_appdata()?.join("ZebarAirPods").join("status.json");
    let text = std::fs::read_to_string(f).ok()?;
    let v: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let at = chrono::DateTime::parse_from_rfc3339(v["updatedAt"].as_str()?).ok()?;
    let age = chrono::Utc::now().signed_duration_since(at).num_seconds();
    if age > 15 {
        return Some(json!({"connected": false, "stale": true}));
    }
    Some(v["status"].clone())
}

/// Default location of the helper inside the Zebar config.
pub fn airpods_helper_default() -> Option<PathBuf> {
    let p = dirs::home_dir()?.join(r".glzr\zebar\sketchybar-windows\airpods-helper\publish\AirPodsStatus.exe");
    p.is_file().then_some(p)
}

const GAME_PROBE: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -Namespace AO -Name GameProbe -MemberDefinition @'
[DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
'@
$st = 0; [void][AO.GameProbe]::SHQueryUserNotificationState([ref]$st)
$fgp = [uint32]0; [void][AO.GameProbe]::GetWindowThreadProcessId([AO.GameProbe]::GetForegroundWindow(), [ref]$fgp)
$fg = if ($fgp) { (Get-Process -Id $fgp).ProcessName } else { $null }
$names = @(__NAMES__)
$re = 'steamapps\common\|\Epic Games\|\XboxGames\|GOG Galaxy\Games\|\Riot Games\|\EA Games\|Ubisoft Game Launcher\games\'
$procs = @(Get-Process | Where-Object { ($_.Path -and $_.Path -match $re) -or ($names -contains $_.ProcessName.ToLower()) } |
  ForEach-Object { [pscustomobject]@{ n = $_.ProcessName; p = [string]$_.Path } })
[pscustomobject]@{ state = $st; fg = $fg; procs = $procs } | ConvertTo-Json -Compress -Depth 3
"#;

/// The game that is running right now, if any: an exclusive-fullscreen Direct3D app
/// (`SHQueryUserNotificationState`), a process from the user's game list, or anything running
/// from a launcher's game folder (Steam, Epic, Xbox, GOG, Riot, EA, Ubisoft).
pub async fn game_running(patterns: &[String]) -> Option<String> {
    let names: Vec<String> = patterns
        .iter()
        .map(|p| p.trim().to_ascii_lowercase())
        .map(|p| p.strip_suffix(".exe").unwrap_or(&p).to_string())
        .filter(|p| !p.is_empty())
        .map(|p| ps_quote(&p))
        .collect();
    let script = GAME_PROBE.replace("__NAMES__", &names.join(","));
    let out = cmd::powershell(&script, Duration::from_secs(30)).await;
    let v: Value = serde_json::from_str(out.stdout.trim()).ok()?;
    super::parse_game_probe(&v, patterns)
}

/// Start the helper hidden if it is not already running (as airpods-status.ps1 does).
pub async fn ensure_airpods_helper(exe: &std::path::Path) {
    let script = format!(
        "if (-not (Get-Process AirPodsStatus -ErrorAction SilentlyContinue)) {{ Start-Process -FilePath {} -WindowStyle Hidden }}",
        ps_quote(&exe.to_string_lossy())
    );
    let _ = cmd::powershell(&script, Duration::from_secs(20)).await;
}

/// The IPVanish app's data folder (settings JSON + cached server catalog), if present.
pub fn ipvanish_dir() -> Option<PathBuf> {
    Some(local_appdata()?.join("IPVanish").join("VPN")).filter(|d| d.is_dir())
}

/// Raw output of three ICMP echo probes (parsed by `super::parse_ping`).
pub async fn ping_raw(host: &str) -> String {
    cmd::run("ping", &["-n", "3", "-w", "1000", host], Duration::from_secs(10)).await.stdout
}
