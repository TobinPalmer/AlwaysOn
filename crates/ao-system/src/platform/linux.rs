//! Linux implementation (development build; also covers real Linux laptops with asus-wmi).
use std::path::{Path, PathBuf};
use std::time::Duration;

use ao_core::{ApiError, Ctx};

use super::{ArpEntry, FanReading, FileRoot, KeepAwake, OsPretty, PowerOp, WifiInfo};
use crate::perf::{Fan, GpuMode, PerfMode};
use crate::processes::Priority;

fn read_trim(p: impl AsRef<Path>) -> Option<String> {
    std::fs::read_to_string(p).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

// ───────────────────────────── telemetry ─────────────────────────────

/// `fan*_input` from every hwmon device (asus, thinkpad, dell_smm, nct67xx…).
pub fn fans() -> Vec<FanReading> {
    let mut v = Vec::new();
    let Ok(rd) = std::fs::read_dir("/sys/class/hwmon") else { return v };
    let mut dirs: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
    dirs.sort();
    for d in dirs {
        let chip = read_trim(d.join("name")).unwrap_or_else(|| "fan".into());
        for i in 1..=8 {
            let Some(rpm) = read_trim(d.join(format!("fan{i}_input"))).and_then(|s| s.parse::<u32>().ok()) else {
                continue;
            };
            let label = read_trim(d.join(format!("fan{i}_label"))).unwrap_or_else(|| format!("{chip} {i}"));
            v.push(FanReading { name: label, rpm });
        }
    }
    v
}

/// Handled through sysinfo components on Linux.
pub fn cpu_temp_hw() -> Option<f32> {
    None
}

pub fn bios_version() -> Option<String> {
    let v = read_trim("/sys/class/dmi/id/bios_version")?;
    Some(match read_trim("/sys/class/dmi/id/bios_date") {
        Some(d) => format!("{v} ({d})"),
        None => v,
    })
}

pub fn os_pretty() -> Option<OsPretty> {
    let text = std::fs::read_to_string("/etc/os-release").ok()?;
    let get = |k: &str| {
        text.lines()
            .find_map(|l| l.strip_prefix(&format!("{k}=")))
            .map(|v| v.trim_matches('"').to_string())
    };
    let mut name = get("PRETTY_NAME").or_else(|| get("NAME"))?;
    if ao_core::os::is_wsl() {
        name.push_str(" (WSL)");
    }
    Some(OsPretty { name, version: get("VERSION_ID"), build: sysinfo::System::kernel_version().ok() })
}

// ───────────────────────────── perf ─────────────────────────────
// asus-wmi exposes `platform_profile` and `charge_control_end_threshold`; custom fan curves via
// hwmon are not wired up here (needs root and is model specific).

const PROFILE: &str = "/sys/firmware/acpi/platform_profile";
const PROFILE_CHOICES: &str = "/sys/firmware/acpi/platform_profile_choices";

pub fn asus_present() -> bool {
    false
}
pub fn hw_set_mode(_mode: PerfMode) -> Result<(), ApiError> {
    Err(ApiError::unsupported("ASUS ACPI performance modes"))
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

fn charge_file() -> Option<PathBuf> {
    let rd = std::fs::read_dir("/sys/class/power_supply").ok()?;
    rd.flatten()
        .map(|e| e.path().join("charge_control_end_threshold"))
        .find(|p| p.exists())
}

pub fn charge_limit_supported() -> bool {
    charge_file().is_some()
}
pub fn hw_charge_limit() -> Option<u8> {
    read_trim(charge_file()?)?.parse().ok()
}
pub fn hw_set_charge_limit(limit: u8) -> Result<(), ApiError> {
    let f = charge_file().ok_or_else(|| ApiError::unsupported("charge limit"))?;
    std::fs::write(&f, limit.to_string())
        .map_err(|e| ApiError::internal(format!("writing {} failed ({e}); needs root", f.display())))
}
pub fn hw_gpu_mode() -> Option<GpuMode> {
    None
}
pub fn hw_set_gpu_eco(_eco: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("GPU eco mode"))
}

pub fn os_power_mode_supported() -> bool {
    Path::new(PROFILE).exists()
}
pub fn os_power_mode() -> Option<PerfMode> {
    Some(match read_trim(PROFILE)?.as_str() {
        "low-power" | "quiet" | "cool" => PerfMode::Silent,
        "balanced" | "balanced-performance" => PerfMode::Balanced,
        "performance" => PerfMode::Turbo,
        _ => return None,
    })
}
pub fn set_os_power_mode(mode: PerfMode) -> Result<(), ApiError> {
    let choices = read_trim(PROFILE_CHOICES).unwrap_or_default();
    let has = |c: &str| choices.split_whitespace().any(|x| x == c);
    let want = match mode {
        PerfMode::Silent if has("quiet") => "quiet",
        PerfMode::Silent => "low-power",
        PerfMode::Balanced => "balanced",
        PerfMode::Turbo => "performance",
    };
    std::fs::write(PROFILE, want).map_err(|e| ApiError::internal(format!("writing platform_profile failed ({e}); needs root")))
}

// ───────────────────────────── power ─────────────────────────────

pub fn power_supported() -> bool {
    // Inside WSL these would act on the WSL VM, not the PC.
    !ao_core::os::is_wsl() && ao_core::cmd::which("systemctl")
}

async fn run_ok(program: &str, args: &[&str]) -> Result<(), ApiError> {
    let out = ao_core::cmd::run(program, args, Duration::from_secs(15)).await;
    if out.ok() {
        Ok(())
    } else {
        Err(ApiError::internal(format!("{program} failed: {}", out.stderr.trim())))
    }
}

pub async fn power_op(op: PowerOp) -> Result<(), ApiError> {
    if !power_supported() {
        return Err(ApiError::unsupported("power control (WSL or no systemd)"));
    }
    match op {
        PowerOp::Lock => run_ok("loginctl", &["lock-sessions"]).await,
        PowerOp::Sleep => run_ok("systemctl", &["suspend"]).await,
        PowerOp::Hibernate => run_ok("systemctl", &["hibernate"]).await,
        PowerOp::Restart => run_ok("systemctl", &["reboot"]).await,
        PowerOp::Shutdown => run_ok("systemctl", &["poweroff"]).await,
        PowerOp::Logout => {
            let user = std::env::var("USER").unwrap_or_default();
            if user.is_empty() {
                return Err(ApiError::internal("USER not set"));
            }
            run_ok("loginctl", &["terminate-user", &user]).await
        }
        PowerOp::DisplayOff => {
            if ao_core::cmd::which("xset") {
                run_ok("xset", &["dpms", "force", "off"]).await
            } else {
                Err(ApiError::unsupported("display off (needs xset)"))
            }
        }
    }
}

pub async fn cancel_os_shutdown() {}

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
    if !ao_core::cmd::which("systemd-inhibit") {
        return Err(ApiError::unsupported("keep awake (needs systemd-inhibit)"));
    }
    let what = if display { "idle:sleep" } else { "sleep" };
    let child = ao_core::cmd::std_command("systemd-inhibit")
        .args([&format!("--what={what}"), "--who=AlwaysOn", "--why=Keep awake requested", "--mode=block", "sleep", "infinity"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| ApiError::internal(format!("systemd-inhibit: {e}")))?;
    Ok(KeepAwake { _inner: Box::new(ChildGuard(std::sync::Mutex::new(child))) })
}

/// power-profiles-daemon profiles (performance / balanced / power-saver).
/// Windows-only (`powercfg /batteryreport`).
pub async fn battery_report(_dir: &std::path::Path) -> Option<String> {
    None
}

pub async fn power_plans() -> Result<Vec<super::PowerPlan>, ApiError> {
    if !ao_core::cmd::which("powerprofilesctl") {
        return Err(ApiError::unsupported("power plans (no powerprofilesctl)"));
    }
    let out = ao_core::cmd::run("powerprofilesctl", &["list"], Duration::from_secs(8)).await;
    if !out.ok() {
        return Err(ApiError::internal(format!("powerprofilesctl: {}", out.stderr.trim())));
    }
    Ok(super::parse_powerprofilesctl(&out.stdout))
}

pub async fn set_power_plan(id: &str) -> Result<(), ApiError> {
    if !ao_core::cmd::which("powerprofilesctl") {
        return Err(ApiError::unsupported("power plans (no powerprofilesctl)"));
    }
    let out = ao_core::cmd::run("powerprofilesctl", &["set", id], Duration::from_secs(8)).await;
    if out.ok() {
        Ok(())
    } else {
        Err(ApiError::internal(format!("powerprofilesctl: {}", out.stderr.trim())))
    }
}

// ───────────────────────────── network ─────────────────────────────

pub async fn wifi() -> Option<WifiInfo> {
    if !ao_core::cmd::which("nmcli") {
        return None;
    }
    let out = ao_core::cmd::run("nmcli", &["-t", "-f", "ACTIVE,SSID,SIGNAL,BSSID,CHAN,RATE,SECURITY", "dev", "wifi"], Duration::from_secs(8)).await;
    crate::network::parse_nmcli_wifi(&out.stdout)
}

pub async fn arp_table() -> Vec<ArpEntry> {
    let out = ao_core::cmd::run("ip", &["neigh"], Duration::from_secs(8)).await;
    crate::network::parse_ip_neigh(&out.stdout)
}

/// Reverse DNS through NSS (`getent hosts`), so /etc/hosts, DNS PTR and nss-mdns all apply.
pub async fn reverse_dns(ip: std::net::IpAddr) -> Option<String> {
    let out = ao_core::cmd::run("getent", &["hosts", &ip.to_string()], Duration::from_secs(3)).await;
    if !out.ok() {
        return None;
    }
    crate::network::parse_getent_hosts(&out.stdout)
}

// ───────────────────────────── processes ─────────────────────────────

/// No portable input-idle source on Linux (X11/Wayland/WSL all differ).
pub fn idle_seconds() -> Option<u64> {
    None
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
    ("ping".into(), vec!["-c".into(), count.to_string(), "-W".into(), "2".into(), "-i".into(), "0.2".into(), host.into()])
}

pub fn traceroute_command(host: &str) -> (String, Vec<String>) {
    let v = ["-n", "-q", "3", "-w", "1", "-m", "20"];
    ("traceroute".into(), v.iter().map(|s| s.to_string()).chain(std::iter::once(host.to_string())).collect())
}

/// Per-process byte counters need packet capture on Linux (nethogs-style); not offered.
pub fn net_app_take() -> Result<std::collections::HashMap<u32, (u64, u64)>, String> {
    Err("per-app network usage isn't available on Linux".into())
}

pub async fn net_block_app(_app: &str, _exe: &Path, _block: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("pausing an app's network isn't available on Linux"))
}

pub async fn net_limit_app(_app: &str, _exe: &Path, _bps: Option<u64>) -> Result<(), ApiError> {
    Err(ApiError::unsupported("limiting an app's bandwidth isn't available on Linux"))
}

pub async fn restart_adapter(_name: &str) -> Result<(), ApiError> {
    Err(ApiError::unsupported("restarting an adapter isn't available on Linux"))
}

/// systemd journal (`journalctl -o json`), newest first.
pub async fn event_log(levels: &[crate::eventlog::Level], hours: u32, limit: usize) -> Result<Vec<crate::eventlog::EventEntry>, ApiError> {
    let since = format!("-{hours}h");
    let (lo, hi) = crate::eventlog::syslog_range(levels);
    let prio = format!("{lo}..{hi}");
    let n = limit.to_string();
    let out = ao_core::cmd::run(
        "journalctl",
        &["--no-pager", "-o", "json", "-r", "--since", &since, "-p", &prio, "-n", &n],
        Duration::from_secs(20),
    )
    .await;
    if !out.ok() && out.stdout.trim().is_empty() {
        return Err(ApiError::unsupported(format!("journalctl failed: {}", out.stderr.trim())));
    }
    Ok(crate::eventlog::parse_journal(&out.stdout).into_iter().filter(|e| levels.iter().any(|l| l.as_str() == e.level)).collect())
}

// ───────────────────────────── files ─────────────────────────────

pub async fn open_path(path: &Path) -> Result<(), ApiError> {
    if !ao_core::cmd::which("xdg-open") {
        return Err(ApiError::unsupported("opening files (no xdg-open)"));
    }
    let mut c = ao_core::cmd::command("xdg-open");
    c.arg(path).kill_on_drop(false);
    c.spawn().map_err(|e| ApiError::internal(format!("xdg-open: {e}")))?;
    Ok(())
}

pub fn extra_roots(_ctx: &Ctx) -> Vec<FileRoot> {
    let mut v = Vec::new();
    if ao_core::os::is_wsl() {
        if let Ok(rd) = std::fs::read_dir("/mnt") {
            let mut drives: Vec<_> = rd
                .flatten()
                .filter(|e| e.file_name().len() == 1 && e.path().is_dir())
                .collect();
            drives.sort_by_key(|e| e.file_name());
            for e in drives {
                let l = e.file_name().to_string_lossy().to_uppercase();
                v.push(FileRoot {
                    id: format!("win-{l}"),
                    name: format!("Windows {l}:"),
                    path: Some(e.path().to_string_lossy().into()),
                    kind: "drive".into(),
                    total: None,
                    free: None,
                });
            }
        }
    }
    v
}

// ───────────────────────────── startup apps / app icons / Wi-Fi ─────────────────────────────

mod wlan;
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
