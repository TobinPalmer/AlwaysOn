//! Windows implementation (primary target: ASUS ROG Zephyrus G14, agent elevated in the user session).
mod atk;
mod etw;
mod procmeta;
mod procs;
mod startup;
mod wlan;
mod preview;
pub use preview::file_poster;
pub use procmeta::exe_icon_png;
mod wake;
mod sensors;
mod inventory;
pub use inventory::{cpu_clusters, disk_health};
pub use sensors::{cpu_boost, cpu_core_mhz, cpu_sensors, crash_event_since, hw_gpu_mux_supported, hw_ppt_supported, hw_set_gpu_mux, hw_set_ppt, set_cpu_boost};
pub use etw::net_app_take;
pub use startup::{startup_list, startup_set};
pub use wlan::{wifi_connect, wifi_prefer_ethernet, wifi_set_enabled, wifi_state};
pub use wake::{reboot_pending, set_wake_timer, wake_sys};
pub use procs::{exe_meta, process_extras, process_gpu, process_handles, relaunch, set_efficiency, suspend_process};

use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use ao_core::{ApiError, Ctx};
use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LUID};
use windows_sys::Win32::Security::{
    AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED, TOKEN_ADJUST_PRIVILEGES,
    TOKEN_PRIVILEGES, TOKEN_QUERY,
};
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows_sys::Win32::System::Power::{
    SetSuspendState, SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
};
use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ};
use windows_sys::Win32::System::Shutdown::LockWorkStation;
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, HWND_BROADCAST, SC_MONITORPOWER, WM_SYSCOMMAND};

use super::{AgentRuntime, ArpEntry, FanReading, FileRoot, KeepAwake, OsPretty, PowerOp, WifiInfo};
use crate::perf::{Fan, GpuMode, PerfMode};
use crate::processes::Priority;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

// ───────────────────────────── registry ─────────────────────────────

fn reg_sz(root: HKEY, sub: &str, value: &str) -> Option<String> {
    let (sub_w, val_w) = (wide(sub), wide(value));
    let mut size: u32 = 0;
    unsafe {
        if RegGetValueW(root, sub_w.as_ptr(), val_w.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), std::ptr::null_mut(), &mut size) != 0 {
            return None;
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2) + 1];
        let mut size2 = (buf.len() * 2) as u32;
        if RegGetValueW(root, sub_w.as_ptr(), val_w.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut size2) != 0 {
            return None;
        }
        let len = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        let s = String::from_utf16_lossy(&buf[..len]).trim().to_string();
        (!s.is_empty()).then_some(s)
    }
}

fn reg_dword(root: HKEY, sub: &str, value: &str) -> Option<u32> {
    let (sub_w, val_w) = (wide(sub), wide(value));
    let mut data: u32 = 0;
    let mut size: u32 = 4;
    let rc = unsafe {
        RegGetValueW(root, sub_w.as_ptr(), val_w.as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(), (&mut data as *mut u32).cast(), &mut size)
    };
    (rc == 0).then_some(data)
}

// ───────────────────────────── telemetry ─────────────────────────────

pub fn fans() -> Vec<FanReading> {
    let mut v = Vec::new();
    if let Some(r) = atk::fan_rpm(atk::CPU_FAN) {
        v.push(FanReading { name: "CPU".into(), rpm: r });
    }
    if let Some(r) = atk::fan_rpm(atk::GPU_FAN) {
        v.push(FanReading { name: "GPU".into(), rpm: r });
    }
    if !v.is_empty() {
        if let Some(r) = atk::fan_rpm(atk::MID_FAN) {
            v.push(FanReading { name: "Mid".into(), rpm: r });
        }
    }
    v
}

pub fn cpu_temp_hw() -> Option<f32> {
    atk::temp(atk::TEMP_CPU)
}

pub fn bios_version() -> Option<String> {
    let k = r"HARDWARE\DESCRIPTION\System\BIOS";
    let ver = reg_sz(HKEY_LOCAL_MACHINE, k, "BIOSVersion")?;
    Some(match reg_sz(HKEY_LOCAL_MACHINE, k, "BIOSReleaseDate") {
        Some(d) => format!("{ver} ({d})"),
        None => ver,
    })
}

/// Pid owning the foreground window (the user's active app).
pub fn foreground_pid() -> Option<u32> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    // SAFETY: plain Win32 queries; a null HWND is handled before use.
    unsafe {
        let h = GetForegroundWindow();
        if h.is_null() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(h, &mut pid);
        (pid != 0).then_some(pid)
    }
}

pub fn agent_runtime() -> AgentRuntime {
    AgentRuntime::native()
}

pub fn os_pretty() -> Option<OsPretty> {
    let k = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
    let mut name = reg_sz(HKEY_LOCAL_MACHINE, k, "ProductName")?;
    let build = reg_sz(HKEY_LOCAL_MACHINE, k, "CurrentBuild");
    let build_num: u32 = build.as_deref().and_then(|b| b.parse().ok()).unwrap_or(0);
    // ProductName still says "Windows 10" on Windows 11.
    if build_num >= 22000 {
        name = name.replace("Windows 10", "Windows 11");
    }
    let ubr = reg_dword(HKEY_LOCAL_MACHINE, k, "UBR");
    Some(OsPretty {
        name,
        version: reg_sz(HKEY_LOCAL_MACHINE, k, "DisplayVersion"),
        build: build.map(|b| match ubr {
            Some(u) => format!("{b}.{u}"),
            None => b,
        }),
    })
}

// ───────────────────────────── perf (ASUS ACPI) ─────────────────────────────

pub fn asus_present() -> bool {
    atk::present()
}

fn atk_result(r: Option<bool>, what: &str) -> Result<(), ApiError> {
    match r {
        Some(true) => Ok(()),
        Some(false) => Err(ApiError::internal(format!("BIOS rejected {what}"))),
        None => Err(ApiError::unsupported(format!("{what}: ASUS ACPI driver not available"))),
    }
}

pub fn hw_set_mode(mode: PerfMode) -> Result<(), ApiError> {
    atk_result(atk::devs(atk::PERFORMANCE_MODE, mode.asus_id()), "performance mode")
}

/// Raw DSTS of the performance-mode device (diagnostics only; not all BIOSes report the mode).
pub fn hw_read_mode_raw() -> Option<u32> {
    atk::dsts_raw(atk::PERFORMANCE_MODE, 0)
}

fn curve_dev(fan: Fan) -> u32 {
    match fan {
        Fan::Cpu => atk::CPU_FAN_CURVE,
        Fan::Gpu => atk::GPU_FAN_CURVE,
    }
}

/// Factory/default curve stored in the BIOS for `mode` (16 bytes: 8 temps, 8 percents).
pub fn hw_read_curve(fan: Fan, mode: PerfMode) -> Option<[u8; 16]> {
    atk::dsts_buf(curve_dev(fan), mode.curve_arg())
}

pub fn hw_write_curve(fan: Fan, bytes: &[u8; 16]) -> Result<(), ApiError> {
    atk_result(atk::devs_bytes(curve_dev(fan), bytes), "fan curve")
}

pub fn charge_limit_supported() -> bool {
    atk::present() && atk::device_get(atk::BATTERY_LIMIT).is_some()
}

pub fn hw_charge_limit() -> Option<u8> {
    let v = atk::device_get(atk::BATTERY_LIMIT)?;
    (20..=100).contains(&v).then_some(v as u8)
}

pub fn hw_set_charge_limit(limit: u8) -> Result<(), ApiError> {
    atk_result(atk::devs(atk::BATTERY_LIMIT, limit as u32), "charge limit")
}

/// Keyboard backlight level 0-3 (ASUS ATKACPI), `None` when the device isn't there.
pub fn kbd_backlight() -> Option<u8> {
    if !atk::present() {
        return None;
    }
    let raw = atk::dsts_raw(atk::KBD_BACKLIGHT, 0)?;
    // Presence bit (0x10000) set = device exists.
    (raw & 0x0001_0000 != 0).then_some((raw & 0x7F).min(3) as u8)
}

pub fn set_kbd_backlight(level: u8) -> Result<(), ApiError> {
    atk_result(atk::devs(atk::KBD_BACKLIGHT, 0x80 | u32::from(level.min(3))), "keyboard backlight")
}

pub fn hw_gpu_mode() -> Option<GpuMode> {
    let eco = atk::device_get(atk::GPU_ECO).filter(|v| *v >= 0)?;
    let mux = atk::device_get(atk::GPU_MUX).filter(|v| *v >= 0);
    Some(if mux == Some(0) {
        GpuMode::Ultimate
    } else if eco == 1 {
        GpuMode::Eco
    } else {
        GpuMode::Standard
    })
}

pub fn hw_set_gpu_eco(eco: bool) -> Result<(), ApiError> {
    atk_result(atk::devs(atk::GPU_ECO, eco as u32), "GPU eco mode")
}

// Windows "power mode" (Settings → Power → Power mode) = active overlay scheme.
const OVERLAY_EFFICIENCY: GUID = GUID::from_u128(0x961cc777_2547_4f9d_8174_7d86181b8a7a);
const OVERLAY_BALANCED: GUID = GUID::from_u128(0);
const OVERLAY_BETTER_PERF: GUID = GUID::from_u128(0x3af9b8d9_7c97_431d_ad78_34a8bfea439f);
const OVERLAY_BEST_PERF: GUID = GUID::from_u128(0xded574b5_45a0_4f42_8737_46345c09c238);

type GetOverlayFn = unsafe extern "system" fn(*mut GUID) -> u32;
type SetOverlayFn = unsafe extern "system" fn(GUID) -> u32;

fn overlay_fns() -> Option<(GetOverlayFn, SetOverlayFn)> {
    static FNS: OnceLock<Option<(usize, usize)>> = OnceLock::new();
    let (g, s) = (*FNS.get_or_init(|| unsafe {
        let lib = LoadLibraryW(wide("powrprof.dll").as_ptr());
        if lib.is_null() {
            return None;
        }
        let g = GetProcAddress(lib, c"PowerGetEffectiveOverlayScheme".as_ptr().cast())?;
        let s = GetProcAddress(lib, c"PowerSetActiveOverlayScheme".as_ptr().cast())?;
        Some((g as usize, s as usize))
    }))?;
    unsafe { Some((std::mem::transmute::<usize, GetOverlayFn>(g), std::mem::transmute::<usize, SetOverlayFn>(s))) }
}

fn guid_eq(a: &GUID, b: &GUID) -> bool {
    a.data1 == b.data1 && a.data2 == b.data2 && a.data3 == b.data3 && a.data4 == b.data4
}

pub fn os_power_mode_supported() -> bool {
    overlay_fns().is_some()
}

pub fn os_power_mode() -> Option<PerfMode> {
    let (get, _) = overlay_fns()?;
    let mut g = GUID::from_u128(0);
    if unsafe { get(&mut g) } != 0 {
        return None;
    }
    Some(if guid_eq(&g, &OVERLAY_EFFICIENCY) {
        PerfMode::Silent
    } else if guid_eq(&g, &OVERLAY_BEST_PERF) {
        PerfMode::Turbo
    } else if guid_eq(&g, &OVERLAY_BALANCED) || guid_eq(&g, &OVERLAY_BETTER_PERF) {
        PerfMode::Balanced
    } else {
        return None;
    })
}

pub fn set_os_power_mode(mode: PerfMode) -> Result<(), ApiError> {
    let (_, set) = overlay_fns().ok_or_else(|| ApiError::unsupported("Windows power modes"))?;
    let g = match mode {
        PerfMode::Silent => OVERLAY_EFFICIENCY,
        PerfMode::Balanced => OVERLAY_BALANCED,
        PerfMode::Turbo => OVERLAY_BEST_PERF,
    };
    match unsafe { set(g) } {
        0 => Ok(()),
        rc => Err(ApiError::internal(format!(
            "PowerSetActiveOverlayScheme failed ({rc}); power modes only work with the Balanced power plan"
        ))),
    }
}

// ───────────────────────────── power ─────────────────────────────

pub fn power_supported() -> bool {
    true
}

/// Elevated tokens have SeShutdownPrivilege but it starts disabled.
fn enable_shutdown_privilege() {
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &mut token) == 0 {
            return;
        }
        let mut luid = LUID { LowPart: 0, HighPart: 0 };
        if LookupPrivilegeValueW(std::ptr::null(), wide("SeShutdownPrivilege").as_ptr(), &mut luid) != 0 {
            let tp = TOKEN_PRIVILEGES {
                PrivilegeCount: 1,
                Privileges: [LUID_AND_ATTRIBUTES { Luid: luid, Attributes: SE_PRIVILEGE_ENABLED }],
            };
            AdjustTokenPrivileges(token, 0, &tp, 0, std::ptr::null_mut(), std::ptr::null_mut());
        }
        CloseHandle(token);
    }
}

async fn shutdown_exe(args: &[&str]) -> Result<(), ApiError> {
    let out = ao_core::cmd::run("shutdown.exe", args, Duration::from_secs(15)).await;
    if out.ok() {
        Ok(())
    } else {
        Err(ApiError::internal(format!("shutdown.exe failed: {}{}", out.stderr.trim(), out.stdout.trim())))
    }
}

pub async fn power_op(op: PowerOp) -> Result<(), ApiError> {
    match op {
        PowerOp::Lock => crate::util::blocking(|| {
            if unsafe { LockWorkStation() } != 0 {
                Ok(())
            } else {
                Err(ApiError::internal(format!("LockWorkStation failed: {}", std::io::Error::last_os_error())))
            }
        })
        .await,
        PowerOp::Sleep | PowerOp::Hibernate => {
            let hibernate = op == PowerOp::Hibernate;
            crate::util::blocking(move || {
                enable_shutdown_privilege();
                if unsafe { SetSuspendState(hibernate, false, false) } {
                    Ok(())
                } else {
                    let e = std::io::Error::last_os_error();
                    Err(ApiError::internal(if hibernate {
                        format!("hibernate failed ({e}); is hibernation enabled (powercfg /hibernate on)?")
                    } else {
                        format!("sleep failed ({e})")
                    }))
                }
            })
            .await
        }
        PowerOp::Restart => shutdown_exe(&["/r", "/t", "0"]).await,
        PowerOp::Shutdown => shutdown_exe(&["/s", "/t", "0"]).await,
        PowerOp::Logout => shutdown_exe(&["/l"]).await,
        PowerOp::DisplayOff => crate::util::blocking(|| {
            // 2 = power off. Posted (not sent) so a hung top-level window can't block us.
            unsafe { PostMessageW(HWND_BROADCAST, WM_SYSCOMMAND, SC_MONITORPOWER as usize, 2) };
            Ok(())
        })
        .await,
    }
}

/// Abort a pending `shutdown.exe /t N` (in case one was started outside AlwaysOn too).
pub async fn cancel_os_shutdown() {
    let _ = ao_core::cmd::run("shutdown.exe", &["/a"], Duration::from_secs(10)).await;
}

/// `powercfg /batteryreport /xml` → the XML text (written to `dir`, then read back).
pub async fn battery_report(dir: &std::path::Path) -> Option<String> {
    let _ = std::fs::create_dir_all(dir);
    let path = dir.join("battery-report.xml");
    let p = path.to_string_lossy().to_string();
    let out = ao_core::cmd::run("powercfg.exe", &["/batteryreport", "/xml", "/output", &p], Duration::from_secs(60)).await;
    if !out.ok() {
        tracing::debug!("powercfg /batteryreport failed: {}", out.stderr.trim());
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    Some(crate::util::decode_text(&bytes))
}

pub async fn power_plans() -> Result<Vec<super::PowerPlan>, ApiError> {
    let out = ao_core::cmd::run("powercfg.exe", &["/list"], Duration::from_secs(10)).await;
    if !out.ok() {
        return Err(ApiError::internal(format!("powercfg /list failed: {}", out.stderr.trim())));
    }
    Ok(super::parse_powercfg_list(&out.stdout))
}

pub async fn set_power_plan(id: &str) -> Result<(), ApiError> {
    if !super::is_guid(id) {
        return Err(ApiError::bad("plan id must be a power scheme GUID"));
    }
    let out = ao_core::cmd::run("powercfg.exe", &["/setactive", id], Duration::from_secs(10)).await;
    if out.ok() {
        Ok(())
    } else {
        Err(ApiError::internal(format!("powercfg /setactive failed: {} {}", out.stdout.trim(), out.stderr.trim())))
    }
}

/// Holds the sender; dropping it ends the keep-awake thread (which then clears the request).
#[allow(dead_code)]
struct KeepAwakeThread(std::sync::Mutex<std::sync::mpsc::Sender<()>>);

pub fn keep_awake(display: bool) -> Result<KeepAwake, ApiError> {
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    std::thread::Builder::new()
        .name("ao-keep-awake".into())
        .spawn(move || {
            // Execution state is per-thread, hence the dedicated thread.
            let flags = ES_CONTINUOUS | ES_SYSTEM_REQUIRED | if display { ES_DISPLAY_REQUIRED } else { 0 };
            unsafe { SetThreadExecutionState(flags) };
            loop {
                match rx.recv_timeout(Duration::from_secs(60)) {
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => unsafe {
                        SetThreadExecutionState(flags);
                    },
                    _ => break,
                }
            }
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        })
        .map_err(|e| ApiError::internal(format!("keep-awake thread: {e}")))?;
    Ok(KeepAwake { _inner: Box::new(KeepAwakeThread(std::sync::Mutex::new(tx))) })
}

// ───────────────────────────── network ─────────────────────────────

pub async fn wifi() -> Option<WifiInfo> {
    let out = ao_core::cmd::run("netsh.exe", &["wlan", "show", "interfaces"], Duration::from_secs(8)).await;
    if !out.ok() {
        return None;
    }
    crate::network::parse_netsh_wlan(&out.stdout)
}

pub async fn arp_table() -> Vec<ArpEntry> {
    let out = ao_core::cmd::run("arp.exe", &["-a"], Duration::from_secs(8)).await;
    crate::network::parse_arp_windows(&out.stdout)
}

/// Reverse DNS (PTR / NetBIOS / LLMNR via the Windows resolver).
pub async fn reverse_dns(ip: std::net::IpAddr) -> Option<String> {
    tokio::task::spawn_blocking(move || reverse_dns_blocking(ip)).await.ok().flatten()
}

fn reverse_dns_blocking(ip: std::net::IpAddr) -> Option<String> {
    use windows_sys::Win32::Networking::WinSock::{
        getnameinfo, WSAStartup, AF_INET, NI_NAMEREQD, SOCKADDR, SOCKADDR_IN, WSADATA,
    };
    static WSA: OnceLock<()> = OnceLock::new();
    WSA.get_or_init(|| {
        // SAFETY: valid out-pointer; WSAStartup is ref-counted and never torn down here.
        let mut d: WSADATA = unsafe { std::mem::zeroed() };
        unsafe { WSAStartup(0x0202, &mut d) };
    });
    let std::net::IpAddr::V4(v4) = ip else { return None };
    // SAFETY: plain-old-data struct.
    let mut sa: SOCKADDR_IN = unsafe { std::mem::zeroed() };
    sa.sin_family = AF_INET;
    sa.sin_addr.S_un.S_addr = u32::from_ne_bytes(v4.octets());
    let mut host = [0u8; 1025];
    // SAFETY: sockaddr and buffer are valid for the lengths passed.
    let rc = unsafe {
        getnameinfo(
            &sa as *const SOCKADDR_IN as *const SOCKADDR,
            std::mem::size_of::<SOCKADDR_IN>() as i32,
            host.as_mut_ptr(),
            host.len() as u32,
            std::ptr::null_mut(),
            0,
            NI_NAMEREQD as i32,
        )
    };
    if rc != 0 {
        return None;
    }
    let end = host.iter().position(|b| *b == 0).unwrap_or(host.len());
    let name = String::from_utf8_lossy(&host[..end]).trim().to_string();
    (!name.is_empty() && name != v4.to_string()).then_some(name)
}

pub fn ping_command(host: &str, count: u32) -> (String, Vec<String>) {
    ("ping.exe".into(), vec!["-n".into(), count.to_string(), "-w".into(), "2000".into(), host.into()])
}

/// Numeric traceroute (names are resolved by the caller, with a cache).
pub fn traceroute_command(host: &str) -> (String, Vec<String>) {
    ("tracert.exe".into(), vec!["-d".into(), "-h".into(), "20".into(), "-w".into(), "800".into(), host.into()])
}

fn net_rule_name(app: &str) -> String {
    format!("AlwaysOn block {app}")
}

/// Block (or unblock) all traffic of one program with a Windows Firewall rule pair.
pub async fn net_block_app(app: &str, exe: &Path, block: bool) -> Result<(), ApiError> {
    let name = format!("name={}", net_rule_name(app));
    // Always remove first so repeated pauses don't stack rules.
    ao_core::cmd::run("netsh.exe", &["advfirewall", "firewall", "delete", "rule", &name], Duration::from_secs(15)).await;
    if !block {
        return Ok(());
    }
    let program = format!("program={}", exe.display());
    for dir in ["dir=out", "dir=in"] {
        let out = ao_core::cmd::run(
            "netsh.exe",
            &["advfirewall", "firewall", "add", "rule", &name, dir, "action=block", &program, "enable=yes"],
            Duration::from_secs(15),
        )
        .await;
        if !out.ok() {
            let msg = format!("{} {}", out.stdout.trim(), out.stderr.trim());
            return Err(if msg.contains("elevation") || msg.contains("Access is denied") {
                ApiError::unsupported("pausing an app's network needs the agent to run elevated")
            } else {
                ApiError::internal(format!("netsh: {}", msg.trim()))
            });
        }
    }
    Ok(())
}

/// Block (or unblock) all traffic to/from one LAN address with a Windows Firewall rule pair.
pub async fn net_block_ip(ip: std::net::IpAddr, block: bool) -> Result<(), ApiError> {
    let name = format!("name=AlwaysOn block device {ip}");
    ao_core::cmd::run("netsh.exe", &["advfirewall", "firewall", "delete", "rule", &name], Duration::from_secs(15)).await;
    if !block {
        return Ok(());
    }
    let remote = format!("remoteip={ip}");
    for dir in ["dir=out", "dir=in"] {
        let out = ao_core::cmd::run(
            "netsh.exe",
            &["advfirewall", "firewall", "add", "rule", &name, dir, "action=block", &remote, "enable=yes"],
            Duration::from_secs(15),
        )
        .await;
        if !out.ok() {
            let msg = format!("{} {}", out.stdout.trim(), out.stderr.trim());
            return Err(if msg.contains("elevation") || msg.contains("Access is denied") {
                ApiError::unsupported("blocking a device needs the agent to run elevated")
            } else {
                ApiError::internal(format!("netsh: {}", msg.trim()))
            });
        }
    }
    Ok(())
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Cap one program's upload rate with a QoS policy (Windows can only throttle outbound traffic).
/// `None` removes the policy.
pub async fn net_limit_app(app: &str, exe: &Path, bps: Option<u64>) -> Result<(), ApiError> {
    let policy = ps_quote(&format!("AlwaysOn {app}"));
    let mut script = format!("Remove-NetQosPolicy -Name {policy} -Confirm:$false -ErrorAction SilentlyContinue;");
    if let Some(bps) = bps {
        let file = exe.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_else(|| app.to_string());
        script.push_str(&format!(
            " New-NetQosPolicy -Name {policy} -AppPathNameMatchCondition {} -ThrottleRateActionBitsPerSecond {bps} -ErrorAction Stop | Out-Null",
            ps_quote(&file)
        ));
    }
    let out = ao_core::cmd::run("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", &script], Duration::from_secs(20)).await;
    if !out.ok() {
        let msg = out.stderr.trim().to_string();
        return Err(if msg.contains("Access") || msg.contains("denied") {
            ApiError::unsupported("limiting an app's bandwidth needs the agent to run elevated")
        } else {
            ApiError::internal(format!("QoS policy: {msg}"))
        });
    }
    Ok(())
}

/// Disable and re-enable a network adapter (drops the link for a few seconds).
pub async fn restart_adapter(name: &str) -> Result<(), ApiError> {
    let arg = format!("name={name}");
    let off = ao_core::cmd::run("netsh.exe", &["interface", "set", "interface", &arg, "admin=disabled"], Duration::from_secs(20)).await;
    if !off.ok() {
        return Err(ApiError::internal(format!("netsh: {} {}", off.stdout.trim(), off.stderr.trim())));
    }
    tokio::time::sleep(Duration::from_secs(2)).await;
    let on = ao_core::cmd::run("netsh.exe", &["interface", "set", "interface", &arg, "admin=enabled"], Duration::from_secs(20)).await;
    if !on.ok() {
        return Err(ApiError::internal(format!("adapter disabled but re-enabling failed: {} {}", on.stdout.trim(), on.stderr.trim())));
    }
    Ok(())
}

// ───────────────────────────── event log ─────────────────────────────

/// System + Application logs through `Get-WinEvent`, newest first.
pub async fn event_log(levels: &[crate::eventlog::Level], hours: u32, limit: usize) -> Result<Vec<crate::eventlog::EventEntry>, ApiError> {
    let lv: Vec<String> = levels.iter().flat_map(|l| l.windows_levels()).map(|n| n.to_string()).collect();
    if lv.is_empty() {
        return Ok(Vec::new());
    }
    let script = format!(
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='SilentlyContinue'; \
         Get-WinEvent -FilterHashtable @{{LogName='System','Application'; Level={}; StartTime=(Get-Date).AddHours(-{hours})}} -MaxEvents {limit} | \
         ForEach-Object {{ [pscustomobject]@{{ ts=[DateTimeOffset]::new($_.TimeCreated).ToUnixTimeMilliseconds(); level=[int]$_.Level; log=$_.LogName; source=$_.ProviderName; id=$_.Id; msg=$(if ($_.Message) {{ $_.Message }} else {{ '' }}) }} }} | \
         ConvertTo-Json -Compress",
        lv.join(",")
    );
    let out = ao_core::cmd::run("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", &script], Duration::from_secs(30)).await;
    if !out.ok() && out.stdout.trim().is_empty() {
        return Err(ApiError::internal(format!("Get-WinEvent: {}", out.stderr.trim())));
    }
    Ok(crate::eventlog::parse_winevent(&out.stdout))
}

// ───────────────────────────── processes ─────────────────────────────

/// Seconds since the last keyboard / mouse input in this session.
pub fn idle_seconds() -> Option<u64> {
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // SAFETY: valid, correctly sized out-pointer.
    if unsafe { GetLastInputInfo(&mut info) } == 0 {
        return None;
    }
    // SAFETY: no arguments.
    let now = unsafe { GetTickCount() };
    Some(u64::from(now.wrapping_sub(info.dwTime)) / 1000)
}

struct ProcHandle(HANDLE);
impl Drop for ProcHandle {
    fn drop(&mut self) {
        // SAFETY: handle came from OpenProcess and is closed once.
        unsafe { CloseHandle(self.0) };
    }
}

fn open_process(pid: u32, access: u32) -> Result<ProcHandle, ApiError> {
    use windows_sys::Win32::System::Threading::OpenProcess;
    // SAFETY: plain FFI call; a null handle signals failure.
    let h = unsafe { OpenProcess(access, 0, pid) };
    if h.is_null() {
        return Err(ApiError::bad(format!("can't open process {pid}: {}", std::io::Error::last_os_error())));
    }
    Ok(ProcHandle(h))
}

pub async fn process_priority(pid: u32) -> Result<Option<Priority>, ApiError> {
    use windows_sys::Win32::System::Threading::*;
    let h = open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    // SAFETY: valid process handle.
    let c = unsafe { GetPriorityClass(h.0) };
    Ok(match c {
        IDLE_PRIORITY_CLASS => Some(Priority::Idle),
        BELOW_NORMAL_PRIORITY_CLASS => Some(Priority::BelowNormal),
        NORMAL_PRIORITY_CLASS => Some(Priority::Normal),
        ABOVE_NORMAL_PRIORITY_CLASS => Some(Priority::AboveNormal),
        // Realtime is reported as high (the closest class we let users pick).
        HIGH_PRIORITY_CLASS | REALTIME_PRIORITY_CLASS => Some(Priority::High),
        _ => None,
    })
}

pub async fn set_process_priority(pid: u32, p: Priority) -> Result<(), ApiError> {
    use windows_sys::Win32::System::Threading::*;
    let class = match p {
        Priority::Idle => IDLE_PRIORITY_CLASS,
        Priority::BelowNormal => BELOW_NORMAL_PRIORITY_CLASS,
        Priority::Normal => NORMAL_PRIORITY_CLASS,
        Priority::AboveNormal => ABOVE_NORMAL_PRIORITY_CLASS,
        Priority::High => HIGH_PRIORITY_CLASS,
    };
    let h = open_process(pid, PROCESS_SET_INFORMATION)?;
    // SAFETY: valid process handle opened with PROCESS_SET_INFORMATION.
    if unsafe { SetPriorityClass(h.0, class) } == 0 {
        return Err(ApiError::bad(format!("SetPriorityClass failed: {}", std::io::Error::last_os_error())));
    }
    Ok(())
}

// ───────────────────────────── files ─────────────────────────────

pub async fn open_path(path: &Path) -> Result<(), ApiError> {
    // explorer.exe hands the file to the user's shell, so the app opens un-elevated with the
    // default association (ShellExecute from our elevated process would launch it elevated).
    let mut c = ao_core::cmd::command("explorer.exe");
    c.arg(path);
    c.kill_on_drop(false);
    c.spawn().map_err(|e| ApiError::internal(format!("explorer.exe: {e}")))?;
    Ok(())
}

/// WSL home directories (`\\wsl.localhost\<distro>\home\<user>`). Blocking; call off the runtime.
pub fn extra_roots(ctx: &Ctx) -> Vec<FileRoot> {
    let cfg = ctx.config();
    if !cfg.wsl.enabled {
        return vec![];
    }
    let distro = cfg.wsl.distro.clone();
    let home = format!(r"\\wsl.localhost\{distro}\home");
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&home) {
        for e in rd.flatten() {
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                let user = e.file_name().to_string_lossy().to_string();
                out.push(FileRoot {
                    id: format!("wsl-{user}"),
                    name: format!("WSL ~{user}"),
                    path: Some(format!(r"{home}\{user}")),
                    kind: "wsl".into(),
                    total: None,
                    free: None,
                });
            }
        }
    }
    out
}
