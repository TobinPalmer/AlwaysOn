//! Windows: System Restore, free space on the system drive, the Windows Update pause (registry) and
//! the driver store via `pnputil`.
use super::DriverDevice;
use ao_core::cmd;
use std::time::Duration;

pub const RESTORE_POINTS: bool = true;
pub const DRIVER_ROLLBACK: bool = true;

const T: Duration = Duration::from_secs(60);

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// The agent runs with an administrator token (needed for restore points and the driver store).
pub async fn elevated() -> bool {
    let out = cmd::powershell(
        "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
        T,
    )
    .await;
    out.stdout.trim().eq_ignore_ascii_case("true")
}

/// Create a System Restore checkpoint. Never elevates: a non-admin agent gets a clear error.
pub async fn restore_point_create(desc: &str) -> Result<(), String> {
    let script = format!(
        r#"$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {{ 'ERR:NOT_ELEVATED'; exit }}
try {{
  Checkpoint-Computer -Description {} -RestorePointType MODIFY_SETTINGS -ErrorAction Stop -WarningVariable w -WarningAction SilentlyContinue
  if ($w) {{ 'WARN:' + ($w -join ' ') }} else {{ 'OK' }}
}} catch {{ 'ERR:' + $_.Exception.Message }}"#,
        ps_quote(desc)
    );
    let out = cmd::powershell(&script, Duration::from_secs(300)).await;
    if out.stdout.trim().is_empty() && !out.stderr.trim().is_empty() {
        return super::parse_restore_result(&format!("ERR:{}", out.stderr.lines().next().unwrap_or("")));
    }
    super::parse_restore_result(&out.stdout)
}

/// Creation time of the newest restore point (needs admin to read; `None` otherwise).
pub async fn restore_point_last() -> Option<i64> {
    let out = cmd::powershell(
        "$r = Get-ComputerRestorePoint -ErrorAction SilentlyContinue | Sort-Object SequenceNumber | Select-Object -Last 1; if ($r) { ([DateTimeOffset]$r.ConvertToDateTime($r.CreationTime)).ToUnixTimeMilliseconds() }",
        T,
    )
    .await;
    out.stdout.trim().parse().ok()
}

/// (drive, free bytes) of the system drive.
pub async fn disk_free() -> Option<(String, u64)> {
    let out = cmd::powershell("$d = $env:SystemDrive; \"$d $(([System.IO.DriveInfo]::new($d)).AvailableFreeSpace)\"", T).await;
    let (d, n) = out.stdout.trim().split_once(' ')?;
    Some((d.to_string(), n.trim().parse().ok()?))
}

/// "Pause updates" expiry from Settings → Windows Update (`null` when not paused).
pub async fn winupdate_paused_until() -> Option<i64> {
    let out = cmd::powershell(
        "(Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\WindowsUpdate\\UX\\Settings' -Name PauseUpdatesExpiryTime -ErrorAction SilentlyContinue).PauseUpdatesExpiryTime",
        T,
    )
    .await;
    super::parse_wu_pause(&out.stdout, ao_core::now_ms())
}

/// Settings → Windows Update → "Pause updates" can be set from here (elevated agent only).
pub const WU_PAUSE: bool = true;

/// Pause Windows Update for `days` (0 = resume) by writing the values the Settings app writes under
/// `HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings`. HKLM needs admin: a non-elevated agent gets
/// a clear error and is never elevated. Returns the new expiry (epoch ms) or `None` when resumed.
pub async fn winupdate_pause(days: u32) -> Result<Option<i64>, String> {
    let body = if days == 0 {
        "Remove-ItemProperty -Path $k -Name PauseUpdatesStartTime,PauseUpdatesExpiryTime,PauseFeatureUpdatesStartTime,PauseFeatureUpdatesEndTime,PauseQualityUpdatesStartTime,PauseQualityUpdatesEndTime -ErrorAction SilentlyContinue; 'OK'".to_string()
    } else {
        format!(
            r#"$f = 'yyyy-MM-ddTHH:mm:ssZ'; $s = (Get-Date).ToUniversalTime(); $e = $s.AddDays({days})
foreach ($n in 'PauseUpdatesStartTime','PauseFeatureUpdatesStartTime','PauseQualityUpdatesStartTime') {{ New-ItemProperty -Path $k -Name $n -Value $s.ToString($f) -PropertyType String -Force -ErrorAction Stop | Out-Null }}
foreach ($n in 'PauseUpdatesExpiryTime','PauseFeatureUpdatesEndTime','PauseQualityUpdatesEndTime') {{ New-ItemProperty -Path $k -Name $n -Value $e.ToString($f) -PropertyType String -Force -ErrorAction Stop | Out-Null }}
'OK:' + $e.ToString($f)"#
        )
    };
    let script = format!(
        r#"$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {{ 'ERR:NOT_ELEVATED'; exit }}
$k = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
try {{ if (-not (Test-Path $k)) {{ New-Item -Path $k -Force | Out-Null }}
{body} }} catch {{ 'ERR:' + $_.Exception.Message }}"#
    );
    let out = cmd::powershell(&script, T).await;
    super::parse_wu_pause_result(&out.stdout, ao_core::now_ms())
}

async fn pnputil(args: &[&str]) -> Vec<DriverDevice> {
    let out = cmd::run("pnputil", args, T).await;
    super::parse_pnputil_devices(&out.stdout)
}

/// Devices driven by kernel module `module` (service name), else display adapters of `vendor`.
pub async fn driver_devices(module: Option<&str>, vendor: Option<&str>) -> Vec<DriverDevice> {
    let mut devs = Vec::new();
    if let Some(svc) = module.and_then(super::module_service) {
        let out = cmd::powershell(&format!("Get-CimInstance Win32_PnPEntity -Filter \"Service='{svc}'\" | ForEach-Object {{ $_.PNPDeviceID }}"), T).await;
        for id in out.stdout.lines().map(str::trim).filter(|l| !l.is_empty()).take(4) {
            devs.extend(pnputil(&["/enum-devices", "/instanceid", id, "/drivers"]).await);
        }
    }
    let key = vendor.and_then(super::vendor_key).or_else(|| module.and_then(super::module_vendor));
    if devs.is_empty() {
        if let Some(k) = key {
            devs = pnputil(&["/enum-devices", "/class", "Display", "/drivers"]).await.into_iter().filter(|d| super::vendor_key(&d.manufacturer) == Some(k)).collect();
        }
    }
    devs
}

/// Command that removes `inf` from the driver store and uninstalls it from its devices, so
/// Windows reinstalls the best remaining package (what Device Manager's "Roll Back" achieves).
pub fn driver_delete_cmd(inf: &str) -> Option<tokio::process::Command> {
    let ok = inf.len() < 32 && inf.to_ascii_lowercase().starts_with("oem") && inf.to_ascii_lowercase().ends_with(".inf") && inf.chars().all(|c| c.is_ascii_alphanumeric() || c == '.');
    if !ok {
        return None;
    }
    let mut c = cmd::command("pnputil");
    c.args(["/delete-driver", inf, "/uninstall"]);
    Some(c)
}
