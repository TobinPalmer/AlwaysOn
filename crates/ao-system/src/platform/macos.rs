//! macOS implementation. CPU/memory/disks/processes/battery come from cross-platform crates; fan
//! speeds and CPU temperatures are read (never written) from the SMC through IOKit. Fan control,
//! fan curves, GPU modes and charge limits are not offered: Apple Silicon firmware owns the fans and
//! there is no public API for the rest. The "OS power mode" is Low Power Mode (`pmset`), which needs
//! root, so it's only reported when the agent can actually change it. Power and network use the
//! stock CLI tools.
use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use ao_core::{ApiError, Ctx};

use super::{AgentRuntime, ArpEntry, CoreCluster, DriveHealth, FanReading, FileRoot, KeepAwake, OsPretty, PowerOp, WifiInfo};
use crate::perf::{Fan, GpuMode, PerfMode};
use crate::processes::Priority;

mod smc;

unsafe extern "C" {
    fn geteuid() -> u32;
    fn getpid() -> i32;
    fn dlopen(path: *const std::ffi::c_char, mode: i32) -> *mut std::ffi::c_void;
    fn dlsym(handle: *mut std::ffi::c_void, symbol: *const std::ffi::c_char) -> *mut std::ffi::c_void;
}

pub fn fans() -> Vec<FanReading> {
    let Some(s) = smc::Smc::get() else { return Vec::new() };
    smc::fans(s).into_iter().map(|(name, rpm)| FanReading { name, rpm }).collect()
}

/// Mean of the CPU core sensors (P + E cores on Apple Silicon, die/proximity on Intel).
pub fn cpu_temp_hw() -> Option<f32> {
    static KEYS: OnceLock<Vec<String>> = OnceLock::new();
    let s = smc::Smc::get()?;
    let keys = KEYS.get_or_init(|| smc::cpu_sensor_keys(s));
    smc::average_temp(keys.iter().filter_map(|k| s.read_f64(k)))
}

/// System firmware (iBoot / Boot ROM) version from `system_profiler`.
pub fn bios_version() -> Option<String> {
    static FW: OnceLock<Option<String>> = OnceLock::new();
    FW.get_or_init(|| {
        let out = ao_core::cmd::std_command("system_profiler").args(["SPHardwareDataType", "-json"]).output().ok()?;
        parse_hardware_firmware(&String::from_utf8_lossy(&out.stdout))
    })
    .clone()
}

/// `system_profiler SPHardwareDataType -json` → `boot_rom_version` (Intel adds an SMC suffix in a
/// separate field, which is ignored).
pub fn parse_hardware_firmware(json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let hw = v.get("SPHardwareDataType")?.get(0)?;
    hw.get("boot_rom_version")
        .or_else(|| hw.get("os_loader_version"))
        .and_then(|s| s.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}
/// Pid owning the foreground window: not tracked here (no portable query; X11/Wayland/AppKit
/// differ), so per-app foreground minutes stay 0.
pub fn foreground_pid() -> Option<u32> {
    None
}

pub fn agent_runtime() -> AgentRuntime {
    AgentRuntime::native()
}

pub fn os_pretty() -> Option<OsPretty> {
    Some(OsPretty {
        name: sysinfo::System::long_os_version().ok().unwrap_or_else(|| "macOS".into()),
        version: sysinfo::System::os_version().ok(),
        build: sysinfo::System::kernel_version().ok(),
    })
}

pub fn asus_present() -> bool {
    false
}
pub fn hw_set_mode(_mode: PerfMode) -> Result<(), ApiError> {
    Err(ApiError::unsupported("performance modes"))
}
pub fn hw_read_mode_raw() -> Option<u32> {
    None
}
pub fn hw_read_curve(_fan: Fan, _mode: PerfMode) -> Option<[u8; 16]> {
    None
}
pub fn hw_write_curve(_fan: Fan, _bytes: &[u8; 16]) -> Result<(), ApiError> {
    Err(ApiError::unsupported("fan curves"))
}
pub fn charge_limit_supported() -> bool {
    false
}
pub fn hw_charge_limit() -> Option<u8> {
    None
}
pub fn hw_set_charge_limit(_limit: u8) -> Result<(), ApiError> {
    Err(ApiError::unsupported("charge limit"))
}
// Keyboard backlight: no public API (the private CoreBrightness KeyboardBrightnessClient isn't used).
pub fn kbd_backlight() -> Option<u8> {
    None
}
pub fn set_kbd_backlight(_level: u8) -> Result<(), ApiError> {
    Err(ApiError::unsupported("keyboard backlight"))
}
pub fn hw_gpu_mode() -> Option<GpuMode> {
    None
}
pub fn hw_set_gpu_eco(_eco: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("GPU eco mode"))
}
// ASUS power limits / GPU MUX / CPU boost / live CPU sensors: not available here.
pub fn hw_ppt_supported(_device: u32) -> bool {
    false
}
pub fn hw_set_ppt(_device: u32, _watts: u32) -> Result<(), ApiError> {
    Err(ApiError::unsupported("power limits"))
}
pub fn hw_gpu_mux_supported() -> bool {
    false
}
pub fn hw_set_gpu_mux(_ultimate: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("GPU MUX"))
}
pub async fn cpu_boost() -> Option<u32> {
    None
}
pub async fn set_cpu_boost(_v: u32) -> Result<(), ApiError> {
    Err(ApiError::unsupported("CPU boost mode"))
}
pub fn cpu_sensors() -> (Option<u32>, Option<f64>) {
    (None, None)
}
/// Per-core clocks: no public API on macOS (powermetrics needs root).
pub fn cpu_core_mhz() -> Vec<u32> {
    vec![]
}
/// P/E clusters: not read yet (candidate: `sysctl hw.perflevel0.logicalcpu` / `hw.perflevel1.*`).
pub fn cpu_clusters(_brand: &str) -> Vec<CoreCluster> {
    vec![]
}
/// Drive health: not read yet (candidate: `diskutil info -plist` `SMARTStatus`).
pub async fn disk_health() -> Vec<DriveHealth> {
    vec![]
}
pub async fn crash_event_since(_since_ms: i64) -> Option<(i64, String)> {
    None
}
/// `pmset -g` power-mode keys: `lowpowermode` (0/1, every recent Mac) and `powermode`
/// (0 = automatic, 1 = low, 2 = high; only on Macs with High Power Mode).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PmsetModes {
    pub lowpowermode: Option<u8>,
    pub powermode: Option<u8>,
}

pub fn parse_pmset_modes(text: &str) -> PmsetModes {
    let mut m = PmsetModes::default();
    for line in text.lines() {
        let mut it = line.split_whitespace();
        let (Some(k), Some(v)) = (it.next(), it.next()) else { continue };
        let Ok(v) = v.parse::<u8>() else { continue };
        match k {
            "lowpowermode" if m.lowpowermode.is_none() => m.lowpowermode = Some(v),
            "powermode" if m.powermode.is_none() => m.powermode = Some(v),
            _ => {}
        }
    }
    m
}

pub fn pmset_mode_to_perf(m: PmsetModes) -> Option<PerfMode> {
    match (m.powermode, m.lowpowermode) {
        (Some(1), _) | (None, Some(1)) => Some(PerfMode::Silent),
        (Some(2), _) => Some(PerfMode::Turbo),
        (Some(_), _) | (None, Some(_)) => Some(PerfMode::Balanced),
        (None, None) => None,
    }
}

/// `pmset` arguments for a mode (`None` = this Mac has no such mode, i.e. Turbo without High Power).
/// Only the current power source's profile is changed (`-b` battery / `-c` charger), so a user's
/// "Low Power Mode only on battery" setup survives switching modes while plugged in.
pub fn pmset_args_for(mode: PerfMode, m: PmsetModes, on_battery: bool) -> Option<[&'static str; 3]> {
    let src = if on_battery { "-b" } else { "-c" };
    let (key, val) = match (mode, m.powermode.is_some()) {
        (PerfMode::Silent, true) => ("powermode", "1"),
        (PerfMode::Balanced, true) => ("powermode", "0"),
        (PerfMode::Turbo, true) => ("powermode", "2"),
        (PerfMode::Silent, false) => ("lowpowermode", "1"),
        (PerfMode::Balanced, false) => ("lowpowermode", "0"),
        (PerfMode::Turbo, false) => return None,
    };
    Some([src, key, val])
}

/// `pmset -g ps` → `Now drawing from 'Battery Power'`.
pub fn parse_on_battery(ps: &str) -> bool {
    ps.lines().next().is_some_and(|l| l.contains("'Battery Power'"))
}

fn on_battery() -> bool {
    ao_core::cmd::std_command("pmset")
        .args(["-g", "ps"])
        .output()
        .is_ok_and(|o| parse_on_battery(&String::from_utf8_lossy(&o.stdout)))
}

fn pmset_modes() -> PmsetModes {
    ao_core::cmd::std_command("pmset")
        .arg("-g")
        .output()
        .map(|o| parse_pmset_modes(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or_default()
}

/// Changing Low Power Mode needs root: either the agent runs as root or the user allowed
/// `pmset` through passwordless sudo (`sudo -n` never prompts).
fn pmset_privileged() -> bool {
    static OK: OnceLock<bool> = OnceLock::new();
    *OK.get_or_init(|| {
        let root = unsafe { geteuid() } == 0;
        root || ao_core::cmd::std_command("sudo")
                .args(["-n", "-l", "/usr/bin/pmset"])
                .stdin(std::process::Stdio::null())
                .output()
                .is_ok_and(|o| o.status.success())
    })
}

pub fn os_power_mode_supported() -> bool {
    let m = pmset_modes();
    (m.lowpowermode.is_some() || m.powermode.is_some()) && pmset_privileged()
}
pub fn os_power_mode() -> Option<PerfMode> {
    pmset_mode_to_perf(pmset_modes())
}
pub fn set_os_power_mode(mode: PerfMode) -> Result<(), ApiError> {
    let args = pmset_args_for(mode, pmset_modes(), on_battery())
        .ok_or_else(|| ApiError::unsupported("High Power Mode on this Mac (only Low Power Mode is available)"))?;
    if !pmset_privileged() {
        return Err(ApiError::unsupported("changing Low Power Mode (needs root or passwordless sudo for pmset)"));
    }
    let root = unsafe { geteuid() } == 0;
    let out = if root {
        ao_core::cmd::std_command("pmset").args(args).output()
    } else {
        ao_core::cmd::std_command("sudo").args(["-n", "/usr/bin/pmset"]).args(args).stdin(std::process::Stdio::null()).output()
    }
    .map_err(|e| ApiError::internal(format!("pmset: {e}")))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(ApiError::internal(format!("pmset failed: {}", String::from_utf8_lossy(&out.stderr).trim())))
    }
}

pub fn power_supported() -> bool {
    true
}

async fn run_ok(program: &str, args: &[&str]) -> Result<(), ApiError> {
    let out = ao_core::cmd::run(program, args, Duration::from_secs(15)).await;
    if out.ok() {
        Ok(())
    } else {
        Err(ApiError::internal(format!("{program} failed: {}", out.stderr.trim())))
    }
}

async fn system_events(verb: &str) -> Result<(), ApiError> {
    run_ok("osascript", &["-e", &format!("tell application \"System Events\" to {verb}")]).await
}

/// Lock immediately via `SACLockScreenImmediate` (login.framework, what the Lock Screen menu item
/// calls). Needs no Accessibility permission, unlike synthesizing Ctrl-Cmd-Q.
fn lock_screen_native() -> bool {
    unsafe {
        let h = dlopen(c"/System/Library/PrivateFrameworks/login.framework/Versions/Current/login".as_ptr(), 1);
        if h.is_null() {
            return false;
        }
        let f = dlsym(h, c"SACLockScreenImmediate".as_ptr());
        if f.is_null() {
            return false;
        }
        let f: extern "C" fn() -> i32 = std::mem::transmute(f);
        f() == 0
    }
}

pub async fn power_op(op: PowerOp) -> Result<(), ApiError> {
    match op {
        PowerOp::Lock => {
            if tokio::task::spawn_blocking(lock_screen_native).await.unwrap_or(false) {
                return Ok(());
            }
            system_events("keystroke \"q\" using {control down, command down}").await
        }
        PowerOp::Sleep => run_ok("pmset", &["sleepnow"]).await,
        PowerOp::Hibernate => Err(ApiError::unsupported("hibernate")),
        PowerOp::Restart => system_events("restart").await,
        PowerOp::Shutdown => system_events("shut down").await,
        PowerOp::Logout => system_events("log out").await,
        PowerOp::DisplayOff => run_ok("pmset", &["displaysleepnow"]).await,
    }
}

pub async fn cancel_os_shutdown() {}

/// Windows-only (`powercfg /batteryreport`).
pub async fn battery_report(_dir: &std::path::Path) -> Option<String> {
    None
}

pub async fn power_plans() -> Result<Vec<super::PowerPlan>, ApiError> {
    Err(ApiError::unsupported("power plans on macOS"))
}

pub async fn set_power_plan(_id: &str) -> Result<(), ApiError> {
    Err(ApiError::unsupported("power plans on macOS"))
}

struct ChildGuard(std::sync::Mutex<std::process::Child>);
impl Drop for ChildGuard {
    fn drop(&mut self) {
        if let Ok(mut c) = self.0.lock() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

pub fn keep_awake(display: bool) -> Result<KeepAwake, ApiError> {
    // `-w <our pid>` makes caffeinate exit by itself if the agent dies without dropping the guard.
    let child = ao_core::cmd::std_command("caffeinate")
        .arg(if display { "-di" } else { "-i" })
        .args(["-w", &unsafe { getpid() }.to_string()])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| ApiError::internal(format!("caffeinate: {e}")))?;
    Ok(KeepAwake { _inner: Box::new(ChildGuard(std::sync::Mutex::new(child))) })
}

/// Current Wi-Fi link from `system_profiler SPAirPortDataType -json` (channel, band, PHY rate,
/// security, RSSI). macOS redacts the SSID/BSSID unless the process has Location Services access;
/// `ipconfig getsummary` is tried as a second source and the SSID is left empty otherwise.
pub async fn wifi() -> Option<WifiInfo> {
    let ports = ao_core::cmd::run("networksetup", &["-listallhardwareports"], Duration::from_secs(8)).await;
    let iface = parse_wifi_device(&ports.stdout).unwrap_or_else(|| "en0".into());
    let out = ao_core::cmd::run("system_profiler", &["SPAirPortDataType", "-json"], Duration::from_secs(20)).await;
    let mut info = parse_airport_json(&out.stdout, &iface)?;
    if info.ssid.is_none() {
        let s = ao_core::cmd::run("ipconfig", &["getsummary", &iface], Duration::from_secs(5)).await;
        let (ssid, bssid) = parse_ipconfig_summary(&s.stdout);
        info.ssid = ssid;
        info.bssid = info.bssid.or(bssid);
    }
    Some(info)
}

/// `networksetup -listallhardwareports` → the device of the `Wi-Fi` (or older `AirPort`) port.
pub fn parse_wifi_device(text: &str) -> Option<String> {
    let mut is_wifi = false;
    for line in text.lines() {
        if let Some(port) = line.strip_prefix("Hardware Port:") {
            let p = port.trim();
            is_wifi = p == "Wi-Fi" || p == "AirPort";
        } else if let Some(dev) = line.strip_prefix("Device:").filter(|_| is_wifi) {
            return Some(dev.trim().to_string()).filter(|d| !d.is_empty());
        }
    }
    None
}

fn unredacted(s: &str) -> Option<String> {
    let s = s.trim();
    (!s.is_empty() && s != "<redacted>").then(|| s.to_string())
}

/// RSSI (dBm) → 0-100 % (the usual linear -100…-50 dBm mapping Windows also uses).
pub fn dbm_to_percent(dbm: i32) -> u8 {
    (2 * (dbm + 100)).clamp(0, 100) as u8
}

pub fn parse_airport_json(json: &str, iface: &str) -> Option<WifiInfo> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let ifaces = v.get("SPAirPortDataType")?.get(0)?.get("spairport_airport_interfaces")?.as_array()?;
    let i = ifaces.iter().find(|i| i.get("_name").and_then(|n| n.as_str()) == Some(iface)).or_else(|| ifaces.first())?;
    let status = i.get("spairport_status_information").and_then(|s| s.as_str()).unwrap_or("");
    let cur = i.get("spairport_current_network_information")?;
    let s = |k: &str| cur.get(k).and_then(|x| x.as_str()).unwrap_or("");
    // "36 (5GHz, 20MHz)"
    let chan_text = s("spairport_network_channel");
    let channel = chan_text.split_whitespace().next().and_then(|c| c.parse::<u32>().ok());
    let band = chan_text
        .split(['(', ','])
        .nth(1)
        .map(|b| b.trim().replace("GHz", " GHz").replace("2 GHz", "2.4 GHz"))
        .filter(|b| b.ends_with("GHz"));
    // "-51 dBm / -90 dBm"
    let signal = s("spairport_signal_noise").split_whitespace().next().and_then(|d| d.parse::<i32>().ok()).map(dbm_to_percent);
    let rate = cur.get("spairport_network_rate").and_then(|r| r.as_f64());
    let auth = s("spairport_security_mode").strip_prefix("spairport_security_mode_").map(security_label);
    Some(WifiInfo {
        ssid: unredacted(s("_name")),
        signal,
        bssid: None,
        radio: unredacted(s("spairport_network_phymode")),
        band,
        channel,
        rx_mbps: rate,
        tx_mbps: rate,
        auth,
        state: Some(status.strip_prefix("spairport_status_").unwrap_or("connected").to_string()),
        interface: i.get("_name").and_then(|n| n.as_str()).map(String::from),
    })
}

/// `wpa2_personal` → `WPA2 Personal`, `wpa3_transition` → `WPA3 Transition`, `none` → `Open`.
fn security_label(mode: &str) -> String {
    if mode == "none" {
        return "Open".into();
    }
    mode.split('_')
        .map(|w| {
            if w.starts_with("wpa") || w.starts_with("wep") || w == "owe" {
                w.to_uppercase()
            } else {
                let mut c = w.chars();
                c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
            }
        })
        .collect::<Vec<String>>()
        .join(" ")
}

/// `ipconfig getsummary <if>` → (SSID, BSSID) when not redacted.
pub fn parse_ipconfig_summary(text: &str) -> (Option<String>, Option<String>) {
    let field = |name: &str| {
        text.lines().find_map(|l| l.trim().strip_prefix(name).and_then(|r| r.trim_start().strip_prefix(':')).and_then(unredacted))
    };
    (field("SSID"), field("BSSID").map(|b| b.to_ascii_lowercase()))
}

pub async fn arp_table() -> Vec<ArpEntry> {
    let out = ao_core::cmd::run("arp", &["-an"], Duration::from_secs(8)).await;
    crate::network::parse_arp_bsd(&out.stdout)
}

/// Reverse DNS via `host` (PTR only; Bonjour names aren't resolved here).
pub async fn reverse_dns(ip: std::net::IpAddr) -> Option<String> {
    let out = ao_core::cmd::run("host", &["-W", "2", &ip.to_string()], Duration::from_secs(3)).await;
    if !out.ok() {
        return None;
    }
    out.stdout
        .lines()
        .find_map(|l| l.split_once("domain name pointer ").map(|(_, n)| n.trim().trim_end_matches('.').to_string()))
        .filter(|n| !n.is_empty())
}

/// Seconds since the last HID input (IOKit `HIDIdleTime`, nanoseconds).
pub fn idle_seconds() -> Option<u64> {
    let out = ao_core::cmd::std_command("ioreg").args(["-c", "IOHIDSystem", "-d", "4"]).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().find(|l| l.contains("\"HIDIdleTime\""))?;
    let ns: u64 = line.rsplit('=').next()?.trim().parse().ok()?;
    Some(ns / 1_000_000_000)
}

/// Raw `AppleSmartBattery` values. On Apple Silicon IOKit's `MaxCapacity`/`CurrentCapacity`
/// are percentages (100), so generic battery crates report ~1 Wh; the real mAh figures live
/// in `AppleRaw*` / `BatteryData` (nested on newer macOS).
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct MacBatteryRaw {
    pub max_mah: Option<f64>,
    pub current_mah: Option<f64>,
    pub design_mah: Option<f64>,
    pub voltage_mv: Option<f64>,
    /// Signed mA, negative while discharging.
    pub amperage_ma: Option<f64>,
}

/// Parse `ioreg -rn AppleSmartBattery` text. Keys may appear top-level (`"K" = v`) or
/// inside the `BatteryData` dict (`"K"=v`); the first occurrence wins.
pub fn parse_smart_battery(text: &str) -> MacBatteryRaw {
    let find = |key: &str| -> Option<i64> {
        let pat = format!("\"{key}\"");
        let mut rest = text;
        while let Some(i) = rest.find(&pat) {
            let after = rest[i + pat.len()..].trim_start();
            rest = &rest[i + pat.len()..];
            let Some(v) = after.strip_prefix('=') else { continue };
            let v = v.trim_start();
            let end = v.find(|c: char| !(c.is_ascii_digit() || c == '-')).unwrap_or(v.len());
            // ioreg prints negative values as wrapped u64.
            if let Ok(n) = v[..end].parse::<i64>() {
                return Some(n);
            }
            if let Ok(n) = v[..end].parse::<u64>() {
                return Some(n as i64);
            }
        }
        None
    };
    let pos = |k: &str| find(k).filter(|n| *n > 0).map(|n| n as f64);
    MacBatteryRaw {
        max_mah: pos("AppleRawMaxCapacity").or_else(|| pos("FullChargeCapacity")),
        current_mah: pos("AppleRawCurrentCapacity").or_else(|| pos("RemainingCapacity")),
        design_mah: pos("DesignCapacity"),
        voltage_mv: pos("Voltage").or_else(|| pos("AppleRawBatteryVoltage")),
        amperage_ma: find("InstantAmperage").or_else(|| find("Amperage")).map(|n| n as f64),
    }
}

/// Blocking.
pub fn smart_battery_raw() -> Option<MacBatteryRaw> {
    let out = ao_core::cmd::std_command("ioreg").args(["-rn", "AppleSmartBattery"]).output().ok()?;
    if !out.status.success() || out.stdout.is_empty() {
        return None;
    }
    Some(parse_smart_battery(&String::from_utf8_lossy(&out.stdout)))
}

pub async fn process_priority(pid: u32) -> Result<Option<Priority>, ApiError> {
    crate::processes::unix_priority(pid).await
}

pub async fn set_process_priority(pid: u32, p: Priority) -> Result<(), ApiError> {
    crate::processes::unix_set_priority(pid, p).await
}

pub fn process_gpu() -> std::collections::HashMap<u32, f64> {
    std::collections::HashMap::new()
}

pub fn process_extras() -> std::collections::HashMap<u32, super::ProcExtra> {
    crate::processes::unix_process_extras()
}

pub fn process_handles(_pid: u32) -> Option<u32> {
    None
}

pub fn suspend_process(pid: u32, suspend: bool) -> Result<(), ApiError> {
    crate::processes::unix_suspend(pid, suspend)
}

pub fn set_efficiency(_pid: u32, _on: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("efficiency mode (Windows 11 only)"))
}

pub async fn exe_meta(_paths: &[String]) -> std::collections::HashMap<String, super::ExeMeta> {
    std::collections::HashMap::new()
}

pub async fn relaunch(exe: &str, args: &[String]) -> Result<(), ApiError> {
    crate::processes::unix_relaunch(exe, args)
}

pub fn ping_command(host: &str, count: u32) -> (String, Vec<String>) {
    ("ping".into(), vec!["-c".into(), count.to_string(), "-W".into(), "2000".into(), host.into()])
}

pub fn traceroute_command(host: &str) -> (String, Vec<String>) {
    let v = ["-n", "-q", "3", "-w", "1", "-m", "20"];
    ("/usr/sbin/traceroute".into(), v.iter().map(|s| s.to_string()).chain(std::iter::once(host.to_string())).collect())
}

/// Not offered yet (candidate: `nettop -P -L 1 -J bytes_in,bytes_out`).
pub fn net_app_take() -> Result<std::collections::HashMap<u32, (u64, u64)>, String> {
    Err("per-app network usage isn't available on macOS yet".into())
}

pub async fn net_block_app(_app: &str, _exe: &Path, _block: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("pausing an app's network isn't available on macOS"))
}

pub async fn net_limit_app(_app: &str, _exe: &Path, _bps: Option<u64>) -> Result<(), ApiError> {
    Err(ApiError::unsupported("limiting an app's bandwidth isn't available on macOS"))
}

pub async fn restart_adapter(_name: &str) -> Result<(), ApiError> {
    Err(ApiError::unsupported("restarting an adapter isn't available on macOS"))
}

/// Not offered (candidate: `log show --predicate 'messageType == error'`, which is slow).
pub async fn event_log(_levels: &[crate::eventlog::Level], _hours: u32, _limit: usize) -> Result<Vec<crate::eventlog::EventEntry>, ApiError> {
    Err(ApiError::unsupported("the system event log isn't available on macOS"))
}

// ───────────────────────────── wake / restart ─────────────────────────────

/// Not offered yet (candidates: `pmset -g log` for wake reasons, `pmset -g sched` for timers).
pub async fn wake_sys() -> Option<super::WakeSys> {
    None
}

/// `pmset schedule wake` needs root, which the agent doesn't have.
pub fn set_wake_timer(_at_ms: Option<i64>) -> Result<bool, ApiError> {
    Err(ApiError::unsupported("wake timers need root on macOS (pmset schedule)"))
}

/// macOS has no "restart required" flag the agent can read.
pub async fn reboot_pending() -> Option<super::RebootSys> {
    None
}

pub async fn net_block_ip(_ip: std::net::IpAddr, _block: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("blocking a LAN device isn't available on macOS"))
}

pub async fn open_path(path: &Path) -> Result<(), ApiError> {
    let mut c = ao_core::cmd::command("open");
    c.arg(path).kill_on_drop(false);
    c.spawn().map_err(|e| ApiError::internal(format!("open: {e}")))?;
    Ok(())
}

pub fn extra_roots(_ctx: &Ctx) -> Vec<FileRoot> {
    let mut v = Vec::new();
    if let Ok(rd) = std::fs::read_dir("/Volumes") {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            v.push(FileRoot {
                id: format!("vol-{name}"),
                name: name.clone(),
                path: Some(e.path().to_string_lossy().into()),
                kind: "drive".into(),
                total: None,
                free: None,
            });
        }
    }
    v
}

// ───────────────────────────── startup apps / app icons / Wi-Fi ─────────────────────────────

mod wlan;
mod preview;
pub use preview::file_poster;
pub use wlan::{wifi_connect, wifi_prefer_ethernet, wifi_set_enabled, wifi_state};

pub async fn startup_list() -> Result<Vec<crate::startup::StartupItem>, ApiError> {
    Err(ApiError::unsupported("startup apps"))
}

pub async fn startup_set(_item: &crate::startup::StartupItem, _enabled: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("startup apps"))
}

pub fn exe_icon_png(_path: &str, _size: u32) -> Option<Vec<u8>> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smart_battery() {
        let t = "  |   \"InstantAmperage\" = 18446744073709550616\n  |   \"Voltage\" = 12612\n  |   \"MaxCapacity\" = 100\n  |   \"BatteryData\" = {\"CurrentCapacity\"=100,\"AppleRawMaxCapacity\"=4588,\"AppleRawCurrentCapacity\"=4528,\"DesignCapacity\"=6075}\n  |   \"FedDetails\" = ({\"FedDesignCapacity\"=0})\n";
        let b = parse_smart_battery(t);
        assert_eq!(b.max_mah, Some(4588.0));
        assert_eq!(b.current_mah, Some(4528.0));
        assert_eq!(b.design_mah, Some(6075.0));
        assert_eq!(b.voltage_mv, Some(12612.0));
        assert_eq!(b.amperage_ma, Some(-1000.0));
        assert_eq!(parse_smart_battery(""), MacBatteryRaw::default());
    }

    #[test]
    fn hardware_firmware() {
        let j = r#"{"SPHardwareDataType":[{"_name":"hardware_overview","boot_rom_version":"20457.41.3","chip_type":"Apple M1 Pro","os_loader_version":"20457.41.3"}]}"#;
        assert_eq!(parse_hardware_firmware(j).as_deref(), Some("20457.41.3"));
        assert_eq!(parse_hardware_firmware("{}"), None);
    }

    #[test]
    fn pmset_modes() {
        let g = "System-wide power settings:\n SleepDisabled\t\t0\nCurrently in use:\n standby              1\n sleep                1 (sleep prevented by caffeinate)\n lowpowermode         0\n womp                 1\n";
        let m = parse_pmset_modes(g);
        assert_eq!(m, PmsetModes { lowpowermode: Some(0), powermode: None });
        assert_eq!(pmset_mode_to_perf(m), Some(PerfMode::Balanced));
        assert_eq!(pmset_args_for(PerfMode::Silent, m, true), Some(["-b", "lowpowermode", "1"]));
        assert_eq!(pmset_args_for(PerfMode::Balanced, m, false), Some(["-c", "lowpowermode", "0"]));
        assert_eq!(pmset_args_for(PerfMode::Turbo, m, false), None);
        assert!(parse_on_battery("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t85%; discharging"));
        assert!(!parse_on_battery("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged"));

        let hp = parse_pmset_modes(" powermode            2\n lowpowermode         0\n");
        assert_eq!(pmset_mode_to_perf(hp), Some(PerfMode::Turbo));
        assert_eq!(pmset_args_for(PerfMode::Turbo, hp, false), Some(["-c", "powermode", "2"]));
        assert_eq!(pmset_mode_to_perf(parse_pmset_modes(" lowpowermode 1\n")), Some(PerfMode::Silent));
        assert_eq!(pmset_mode_to_perf(PmsetModes::default()), None);
    }

    #[test]
    fn wifi_device() {
        let t = "\nHardware Port: Ethernet Adapter (en4)\nDevice: en4\nEthernet Address: b2:35:0f:f7:c1:e7\n\nHardware Port: Wi-Fi\nDevice: en0\nEthernet Address: c8:89:f3:df:68:68\n";
        assert_eq!(parse_wifi_device(t).as_deref(), Some("en0"));
        assert_eq!(parse_wifi_device("Hardware Port: Thunderbolt Bridge\nDevice: bridge0\n"), None);
    }

    #[test]
    fn airport_json() {
        let j = r#"{"SPAirPortDataType":[{"spairport_airport_interfaces":[{"_name":"en0",
          "spairport_current_network_information":{"_name":"<redacted>","spairport_network_channel":"36 (5GHz, 20MHz)",
          "spairport_network_phymode":"802.11ax","spairport_network_rate":286,
          "spairport_security_mode":"spairport_security_mode_wpa2_enterprise","spairport_signal_noise":"-51 dBm / -44 dBm"},
          "spairport_status_information":"spairport_status_connected"},{"_name":"awdl0"}]}]}"#;
        let w = parse_airport_json(j, "en0").unwrap();
        assert_eq!(w.ssid, None);
        assert_eq!(w.channel, Some(36));
        assert_eq!(w.band.as_deref(), Some("5 GHz"));
        assert_eq!(w.signal, Some(98));
        assert_eq!(w.rx_mbps, Some(286.0));
        assert_eq!(w.auth.as_deref(), Some("WPA2 Enterprise"));
        assert_eq!(w.radio.as_deref(), Some("802.11ax"));
        assert_eq!(w.state.as_deref(), Some("connected"));
        assert_eq!(w.interface.as_deref(), Some("en0"));

        let j2 = r#"{"SPAirPortDataType":[{"spairport_airport_interfaces":[{"_name":"en0",
          "spairport_current_network_information":{"_name":"Home","spairport_network_channel":"11 (2GHz, 20MHz)",
          "spairport_security_mode":"spairport_security_mode_none","spairport_signal_noise":"-80 dBm / -90 dBm"}}]}]}"#;
        let w = parse_airport_json(j2, "en0").unwrap();
        assert_eq!(w.ssid.as_deref(), Some("Home"));
        assert_eq!(w.band.as_deref(), Some("2.4 GHz"));
        assert_eq!(w.signal, Some(40));
        assert_eq!(w.auth.as_deref(), Some("Open"));
        // Not associated: no current network block.
        assert_eq!(parse_airport_json(r#"{"SPAirPortDataType":[{"spairport_airport_interfaces":[{"_name":"en0"}]}]}"#, "en0"), None);
        assert_eq!(security_label("wpa3_transition"), "WPA3 Transition");
        assert_eq!(dbm_to_percent(-30), 100);
        assert_eq!(dbm_to_percent(-110), 0);
    }

    #[test]
    fn ipconfig_summary() {
        let t = "<dictionary> {\n  BSSID : <redacted>\n  InterfaceType : WiFi\n  SSID : <redacted>\n  Security : WPA2\n}";
        assert_eq!(parse_ipconfig_summary(t), (None, None));
        let t = "<dictionary> {\n  BSSID : AA:BB:CC:00:11:22\n  SSID : My Net\n}";
        assert_eq!(parse_ipconfig_summary(t), (Some("My Net".into()), Some("aa:bb:cc:00:11:22".into())));
    }
}

/// Hardware smoke test: `cargo test -p ao-system live_readings -- --ignored --nocapture`.
#[cfg(test)]
mod live {
    #[test]
    #[ignore]
    fn live_readings() {
        println!("fans: {:?}", super::fans());
        println!("cpu temp: {:?}", super::cpu_temp_hw());
        println!("firmware: {:?}", super::bios_version());
        println!("power mode: {:?} (settable: {})", super::os_power_mode(), super::os_power_mode_supported());
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        println!("wifi: {:?}", rt.block_on(super::wifi()));
    }
}
