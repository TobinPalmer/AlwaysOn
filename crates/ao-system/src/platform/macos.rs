//! macOS implementation. Telemetry/battery/files come from cross-platform crates; perf/fan control is
//! not available (Apple has no public API), power and network use the stock CLI tools.
use std::path::Path;
use std::time::Duration;

use ao_core::{ApiError, Ctx};

use super::{ArpEntry, FanReading, FileRoot, KeepAwake, OsPretty, PowerOp, WifiInfo};
use crate::perf::{Fan, GpuMode, PerfMode};
use crate::processes::Priority;

pub fn fans() -> Vec<FanReading> {
    Vec::new()
}
pub fn cpu_temp_hw() -> Option<f32> {
    None
}
pub fn bios_version() -> Option<String> {
    None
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
pub fn hw_gpu_mode() -> Option<GpuMode> {
    None
}
pub fn hw_set_gpu_eco(_eco: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("GPU eco mode"))
}
pub fn os_power_mode_supported() -> bool {
    false
}
pub fn os_power_mode() -> Option<PerfMode> {
    None
}
pub fn set_os_power_mode(_mode: PerfMode) -> Result<(), ApiError> {
    Err(ApiError::unsupported("power modes"))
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

pub async fn power_op(op: PowerOp) -> Result<(), ApiError> {
    match op {
        PowerOp::Lock => {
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
    let child = ao_core::cmd::std_command("caffeinate")
        .arg(if display { "-di" } else { "-i" })
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| ApiError::internal(format!("caffeinate: {e}")))?;
    Ok(KeepAwake { _inner: Box::new(ChildGuard(std::sync::Mutex::new(child))) })
}

pub async fn wifi() -> Option<WifiInfo> {
    let out = ao_core::cmd::run("networksetup", &["-getairportnetwork", "en0"], Duration::from_secs(8)).await;
    let ssid = out.stdout.split_once(':').map(|(_, s)| s.trim().to_string()).filter(|s| !s.is_empty())?;
    Some(WifiInfo { ssid: Some(ssid), interface: Some("en0".into()), ..Default::default() })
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

pub async fn process_priority(pid: u32) -> Result<Option<Priority>, ApiError> {
    crate::processes::unix_priority(pid).await
}

pub async fn set_process_priority(pid: u32, p: Priority) -> Result<(), ApiError> {
    crate::processes::unix_set_priority(pid, p).await
}

pub fn ping_command(host: &str, count: u32) -> (String, Vec<String>) {
    ("ping".into(), vec!["-c".into(), count.to_string(), "-W".into(), "2000".into(), host.into()])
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
