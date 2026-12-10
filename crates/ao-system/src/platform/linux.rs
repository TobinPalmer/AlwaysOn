//! Linux implementation (development build; also covers real Linux laptops with asus-wmi).
use std::path::{Path, PathBuf};
use std::time::Duration;

use ao_core::{ApiError, Ctx};

use super::{wsl_version_from_osrelease, AgentRuntime, ArpEntry, CoreCluster, DriveHealth, FanReading, FileRoot, KeepAwake, OsPretty, PowerOp, WifiInfo};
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

/// Pid owning the foreground window: not tracked here (no portable query; X11/Wayland/AppKit
/// differ), so per-app foreground minutes stay 0.
pub fn foreground_pid() -> Option<u32> {
    None
}

pub fn agent_runtime() -> AgentRuntime {
    let distro = || {
        std::env::var("WSL_DISTRO_NAME").ok().filter(|s| !s.is_empty()).or_else(|| {
            os_pretty().map(|o| o.name.trim_end_matches(" (WSL)").to_string())
        })
    };
    if ao_core::os::is_wsl() {
        let rel = std::fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default();
        return AgentRuntime { kind: "wsl", wsl_version: Some(wsl_version_from_osrelease(&rel)), distro: distro() };
    }
    if std::path::Path::new("/.dockerenv").exists() || std::path::Path::new("/run/.containerenv").exists() {
        return AgentRuntime { kind: "container", wsl_version: None, distro: os_pretty().map(|o| o.name) };
    }
    AgentRuntime::native()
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
/// `/sys/class/leds/*::kbd_backlight` (asus-wmi, thinkpad_acpi, dell…).
fn kbd_led() -> Option<PathBuf> {
    std::fs::read_dir("/sys/class/leds")
        .ok()?
        .flatten()
        .map(|e| e.path())
        .find(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with("::kbd_backlight")))
}
/// Level scaled to 0-3 from the LED's `max_brightness`.
pub fn kbd_backlight() -> Option<u8> {
    let d = kbd_led()?;
    let max: u32 = read_trim(d.join("max_brightness"))?.parse().ok().filter(|m| *m > 0)?;
    let cur: u32 = read_trim(d.join("brightness"))?.parse().ok()?;
    Some(((cur * 3 + max / 2) / max).min(3) as u8)
}
pub fn set_kbd_backlight(level: u8) -> Result<(), ApiError> {
    let d = kbd_led().ok_or_else(|| ApiError::unsupported("keyboard backlight"))?;
    let max: u32 = read_trim(d.join("max_brightness")).and_then(|m| m.parse().ok()).unwrap_or(3).max(1);
    let v = (u32::from(level.min(3)) * max + 1) / 3;
    std::fs::write(d.join("brightness"), v.to_string())
        .map_err(|e| ApiError::internal(format!("writing the keyboard backlight failed ({e}); needs root or a udev rule")))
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
/// Current clock per logical CPU from cpufreq (`scaling_cur_freq`, kHz → MHz).
pub fn cpu_core_mhz() -> Vec<u32> {
    let mut out = Vec::new();
    for i in 0.. {
        let dir = PathBuf::from(format!("/sys/devices/system/cpu/cpu{i}"));
        if !dir.exists() {
            break;
        }
        out.push(read_trim(dir.join("cpufreq/scaling_cur_freq")).and_then(|k| k.parse::<u64>().ok()).map(|k| (k / 1000) as u32).unwrap_or(0));
    }
    if out.iter().all(|m| *m == 0) {
        out.clear();
    }
    out
}
/// Hybrid-core clusters: not detected on Linux yet (see PORTING-MACOS.md).
pub fn cpu_clusters(_brand: &str) -> Vec<CoreCluster> {
    vec![]
}
/// Drive health needs `smartctl` as root on Linux: not read.
pub async fn disk_health() -> Vec<DriveHealth> {
    vec![]
}
pub async fn crash_event_since(_since_ms: i64) -> Option<(i64, String)> {
    None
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

// ───────────────────────────── wake / restart ─────────────────────────────

/// Wired NIC Wake-on-LAN state from sysfs (+ `ethtool` when installed) and RTC wake support.
pub async fn wake_sys() -> Option<super::WakeSys> {
    let mut w = super::WakeSys::default();
    let rtc = Path::new("/sys/class/rtc/rtc0/wakealarm").exists();
    w.timers_allowed = (Some(rtc as u32), Some(rtc as u32));
    let mut nics: Vec<PathBuf> = std::fs::read_dir("/sys/class/net").ok()?.flatten().map(|e| e.path()).collect();
    nics.sort();
    let wired = nics.into_iter().find(|p| {
        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        p.join("device").exists()
            && !p.join("wireless").exists()
            && std::fs::read_to_string(p.join("type")).map(|t| t.trim() == "1").unwrap_or(false)
            && !name.starts_with("lo")
    });
    if let Some(p) = wired {
        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let mac = std::fs::read_to_string(p.join("address")).unwrap_or_default().trim().to_ascii_uppercase();
        let armed = std::fs::read_to_string(p.join("device/power/wakeup")).map(|s| s.trim() == "enabled").unwrap_or(false);
        let magic = if ao_core::cmd::which("ethtool") {
            let out = ao_core::cmd::run("ethtool", &[&name], Duration::from_secs(5)).await;
            out.stdout
                .lines()
                .map(str::trim)
                .find(|l| l.starts_with("Wake-on:"))
                .map(|l| l.trim_start_matches("Wake-on:").contains('g'))
        } else {
            None
        };
        w.nic = Some(super::NicWake { iface: name, mac, magic, armed });
    }
    Some(w)
}

/// RTC wake alarm (`/sys/class/rtc/rtc0/wakealarm`, root only).
pub fn set_wake_timer(at_ms: Option<i64>) -> Result<bool, ApiError> {
    let path = Path::new("/sys/class/rtc/rtc0/wakealarm");
    if !path.exists() {
        return Err(ApiError::unsupported("this machine has no RTC wake alarm"));
    }
    let write = |s: String| {
        std::fs::write(path, s).map_err(|e| {
            if e.kind() == std::io::ErrorKind::PermissionDenied {
                ApiError::unsupported("setting a wake alarm needs the agent to run as root")
            } else {
                ApiError::internal(format!("wakealarm: {e}"))
            }
        })
    };
    write("0".into())?;
    if let Some(at) = at_ms {
        write((at / 1000).to_string())?;
    }
    Ok(true)
}

/// Debian/Ubuntu's `/var/run/reboot-required` (+ `.pkgs`).
pub async fn reboot_pending() -> Option<super::RebootSys> {
    let flag = Path::new("/var/run/reboot-required");
    let Ok(meta) = std::fs::metadata(flag) else {
        return Some(super::RebootSys::default());
    };
    let since_ms = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64);
    let mut updates: Vec<String> = std::fs::read_to_string("/var/run/reboot-required.pkgs")
        .unwrap_or_default()
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    updates.dedup();
    Some(super::RebootSys { reasons: vec!["packages"], since_ms, updates })
}

pub async fn net_block_ip(_ip: std::net::IpAddr, _block: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("blocking a LAN device isn't available on Linux"))
}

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
