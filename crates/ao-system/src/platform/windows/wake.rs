//! Wake sources / timers, Wake-on-LAN setup, the AlwaysOn wake timer and Windows' own
//! "restart required" flags.
use std::time::Duration;

use ao_core::ApiError;
use parking_lot::Mutex;
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_NOT_SUPPORTED, FILETIME, HANDLE};
use windows_sys::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegQueryInfoKeyW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
};
use windows_sys::Win32::System::Threading::{CancelWaitableTimer, CreateWaitableTimerW, SetWaitableTimer};

use super::wide;
use crate::platform::{NicWake, RebootSys, WakeSys, WakeTimerSys};

/// One PowerShell round trip for everything `GET /power/wake` shows. Dates are converted to Unix
/// ms inside PowerShell (`powercfg /waketimers` prints them in the user's culture).
const WAKE_PS: &str = r#"
$ErrorActionPreference='SilentlyContinue'
$r=@{}
$r.lastwake=(powercfg /lastwake | Out-String)
$e=Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Power-Troubleshooter';Id=1} -MaxEvents 1
if($e){$x=[xml]$e.ToXml();$d=@{};foreach($n in $x.Event.EventData.Data){$d[$n.Name]=$n.'#text'}
 $r.wake_ms=([DateTimeOffset]$e.TimeCreated).ToUnixTimeMilliseconds()
 try{$r.sleep_ms=([DateTimeOffset]::Parse($d.SleepTime)).ToUnixTimeMilliseconds()}catch{}
 $r.wake_text=[string]$d.WakeSourceText}
$k=Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Kernel-Power';Id=42} -MaxEvents 1
if($k){$r.k42_ms=([DateTimeOffset]$k.TimeCreated).ToUnixTimeMilliseconds()}
$r.armed=(powercfg /devicequery wake_armed | Out-String)
$r.rtc=(powercfg /query SCHEME_CURRENT SUB_SLEEP RTCWAKE | Out-String)
$a=Get-NetAdapter -Physical | Where-Object {$_.MediaType -eq '802.3'} | Sort-Object @{e={$_.Status -ne 'Up'}},ifIndex | Select-Object -First 1
if($a){$r.nic=@{name=[string]$a.Name;desc=[string]$a.InterfaceDescription;mac=[string]$a.MacAddress}
 $p=Get-NetAdapterPowerManagement -Name $a.Name; if($p){$r.nic.magic=[string]$p.WakeOnMagicPacket}}
$r.fast=(Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Power').HiberbootEnabled
$tm=@();$cur=$null
foreach($l in (powercfg /waketimers)){
 if($l -match '^Timer set by (.+?) expires at (.+?) on (.+?)\.?\s*$'){$cur=@{owner=$matches[1];reason=''}
  try{$cur.at_ms=([DateTimeOffset][datetime]::Parse("$($matches[3]) $($matches[2])")).ToUnixTimeMilliseconds()}catch{$cur.at_ms=$null}
  $tm+=$cur}
 elseif($cur -and $l -match '^\s*Reason:\s*(.+)$'){$cur.reason=$matches[1]}}
$r.timers=$tm
$r | ConvertTo-Json -Compress -Depth 4
"#;

#[derive(serde::Deserialize, Default)]
struct PsWake {
    #[serde(default)]
    lastwake: String,
    wake_ms: Option<i64>,
    sleep_ms: Option<i64>,
    wake_text: Option<String>,
    k42_ms: Option<i64>,
    #[serde(default)]
    armed: String,
    #[serde(default)]
    rtc: String,
    nic: Option<PsNic>,
    fast: Option<u32>,
    #[serde(default)]
    timers: Vec<PsTimer>,
}

#[derive(serde::Deserialize)]
struct PsNic {
    name: String,
    desc: String,
    mac: String,
    magic: Option<String>,
}

#[derive(serde::Deserialize)]
struct PsTimer {
    owner: String,
    #[serde(default)]
    reason: String,
    at_ms: Option<i64>,
}

pub async fn wake_sys() -> Option<WakeSys> {
    let out = ao_core::cmd::run("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", WAKE_PS], Duration::from_secs(40)).await;
    let text = out.stdout.trim();
    if text.is_empty() {
        tracing::debug!("wake info: powershell failed: {}", out.stderr.trim());
        return None;
    }
    let p: PsWake = serde_json::from_str(text).map_err(|e| tracing::debug!("wake info json: {e}")).ok()?;
    let (ac, dc) = crate::powerinfo::parse_rtc_setting(&p.rtc);
    let armed = crate::powerinfo::parse_armed(&p.armed);
    let nic = p.nic.map(|n| {
        let is_armed = armed.iter().any(|a| a.eq_ignore_ascii_case(&n.desc) || a.eq_ignore_ascii_case(&n.name));
        NicWake {
            iface: format!("{} ({})", n.name, n.desc),
            mac: n.mac.replace('-', ":").to_ascii_uppercase(),
            magic: n.magic.as_deref().map(|m| m.eq_ignore_ascii_case("Enabled")),
            armed: is_armed,
        }
    });
    Some(WakeSys {
        last_wake_text: Some(p.lastwake),
        last_wake_event: p.wake_ms.map(|ts| (ts, p.wake_text.unwrap_or_default())),
        last_sleep_ms: p.sleep_ms.or(p.k42_ms),
        nic,
        timers_allowed: (ac, dc),
        fast_startup: p.fast.map(|v| v != 0),
        timers: p
            .timers
            .into_iter()
            .filter_map(|t| Some(WakeTimerSys { at_ms: t.at_ms?, owner: t.owner, reason: t.reason }))
            .collect(),
    })
}

// ───────────────────────────── AlwaysOn wake timer ─────────────────────────────

/// The open waitable timer (as isize so the static is Send). Keeping the handle open keeps the
/// timer armed; closing it disarms it.
static TIMER: Mutex<Option<isize>> = Mutex::new(None);

/// Arm (or with `None`, disarm) a resume-capable waitable timer. Returns `false` when the timer is
/// set but the hardware can't resume from it (ERROR_NOT_SUPPORTED).
pub fn set_wake_timer(at_ms: Option<i64>) -> Result<bool, ApiError> {
    let mut g = TIMER.lock();
    if let Some(h) = g.take() {
        unsafe {
            CancelWaitableTimer(h as HANDLE);
            CloseHandle(h as HANDLE);
        }
    }
    let Some(at) = at_ms else { return Ok(true) };
    unsafe {
        let h = CreateWaitableTimerW(std::ptr::null(), 1, std::ptr::null());
        if h.is_null() {
            return Err(ApiError::internal(format!("CreateWaitableTimer failed: {}", std::io::Error::last_os_error())));
        }
        // Positive due time = absolute UTC FILETIME (100 ns ticks since 1601).
        let due: i64 = (at + 11_644_473_600_000) * 10_000;
        if SetWaitableTimer(h, &due, 0, None, std::ptr::null(), 1) == 0 {
            let e = std::io::Error::last_os_error();
            CloseHandle(h);
            return Err(ApiError::internal(format!("SetWaitableTimer failed: {e}")));
        }
        let resumes = GetLastError() != ERROR_NOT_SUPPORTED;
        *g = Some(h as isize);
        Ok(resumes)
    }
}

// ───────────────────────────── restart required ─────────────────────────────

const WU_REBOOT: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired";
const CBS_REBOOT: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending";
const SESSION_MGR: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager";

/// `Some(last write time ms)` when HKLM\`sub` exists.
fn key_written_ms(sub: &str) -> Option<Option<i64>> {
    let w = wide(sub);
    let mut k: HKEY = std::ptr::null_mut();
    unsafe {
        if RegOpenKeyExW(HKEY_LOCAL_MACHINE, w.as_ptr(), 0, KEY_READ, &mut k) != 0 {
            return None;
        }
        let mut ft = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        let rc = RegQueryInfoKeyW(
            k,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut ft,
        );
        RegCloseKey(k);
        let ticks = ((ft.dwHighDateTime as u64) << 32) | ft.dwLowDateTime as u64;
        Some((rc == 0 && ticks > 0).then(|| (ticks / 10_000) as i64 - 11_644_473_600_000))
    }
}

/// Whether value `name` exists under HKLM\`sub` (and is non-empty).
fn value_present(sub: &str, name: &str) -> bool {
    let (w, n) = (wide(sub), wide(name));
    let mut k: HKEY = std::ptr::null_mut();
    unsafe {
        if RegOpenKeyExW(HKEY_LOCAL_MACHINE, w.as_ptr(), 0, KEY_READ, &mut k) != 0 {
            return false;
        }
        let mut size: u32 = 0;
        let rc = RegQueryValueExW(k, n.as_ptr(), std::ptr::null(), std::ptr::null_mut(), std::ptr::null_mut(), &mut size);
        RegCloseKey(k);
        rc == 0 && size > 4
    }
}

const UPDATES_PS: &str = r#"
$ErrorActionPreference='SilentlyContinue'
$s=(New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher()
$s.Online=$false
$r=$s.Search('RebootRequired=1')
@($r.Updates | ForEach-Object { [string]$_.Title }) | ConvertTo-Json -Compress
"#;

pub async fn reboot_pending() -> Option<RebootSys> {
    let (reasons, since) = crate::util::blocking(|| {
        let mut reasons = Vec::new();
        let mut since: Option<i64> = None;
        let mut note = |r: &'static str, t: Option<i64>| {
            reasons.push(r);
            if let Some(t) = t {
                since = Some(since.map_or(t, |s: i64| s.min(t)));
            }
        };
        if let Some(t) = key_written_ms(WU_REBOOT) {
            note("windows_update", t);
        }
        if let Some(t) = key_written_ms(CBS_REBOOT) {
            note("cbs", t);
        }
        if value_present(SESSION_MGR, "PendingFileRenameOperations") {
            note("file_rename", None);
        }
        Ok((reasons, since))
    })
    .await
    .ok()?;
    let mut updates = Vec::new();
    if reasons.iter().any(|r| *r == "windows_update" || *r == "cbs") {
        let out = ao_core::cmd::run("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", UPDATES_PS], Duration::from_secs(90)).await;
        updates = crate::powerinfo::parse_titles(&out.stdout);
    }
    Some(RebootSys { reasons, since_ms: since, updates })
}
