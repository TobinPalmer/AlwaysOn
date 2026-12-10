//! OS-specific code. Every platform module exposes the same set of free functions (same names and
//! signatures); this file re-exports the one for the current target and holds the shared types.
//!
//! Functions every platform provides:
//! * telemetry: `fans()`, `cpu_temp_hw()`, `bios_version()`, `os_pretty()`, `agent_runtime()`,
//!   `cpu_core_mhz()`, `cpu_clusters()`, `disk_health()` (async)
//! * perf (ASUS / OS power modes): `asus_present()`, `hw_set_mode()`, `hw_read_mode_raw()`,
//!   `hw_read_curve()`, `hw_write_curve()`, `charge_limit_supported()`, `hw_charge_limit()`,
//!   `hw_set_charge_limit()`, `hw_gpu_mode()`, `hw_set_gpu_eco()`, `os_power_mode()`,
//!   `set_os_power_mode()`, `os_power_mode_supported()`
//! * power: `power_supported()`, `power_op()`, `cancel_os_shutdown()`, `keep_awake()`,
//!   `power_plans()`, `set_power_plan()`
//! * wake / restart: `wake_sys()`, `set_wake_timer()`, `reboot_pending()`
//! * power limits / MUX / boost: `hw_ppt_supported()`, `hw_set_ppt()`, `hw_gpu_mux_supported()`,
//!   `hw_set_gpu_mux()`, `cpu_boost()`, `set_cpu_boost()`, `cpu_sensors()`, `crash_event_since()`
//! * battery: `battery_report()`
//! * lighting: `kbd_backlight()`, `set_kbd_backlight()`
//! * network: `wifi()`, `arp_table()`, `ping_command()`
//! * files: `open_path()`, `extra_roots()`
//! * processes: `foreground_pid()`, `process_priority()`, `set_process_priority()`, `process_gpu()`,
//!   `process_extras()`, `process_handles()`, `suspend_process()`, `set_efficiency()`,
//!   `exe_meta()`, `relaunch()`, `exe_icon_png()`
//! * startup apps: `startup_list()`, `startup_set()`
//! * Wi-Fi: `wifi_state()`, `wifi_connect()`, `wifi_set_enabled()`, `wifi_prefer_ethernet()`
use serde::Serialize;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use self::windows::*;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use self::linux::*;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use self::macos::*;

#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
compile_error!("ao-system supports windows, linux and macos");

/// Where the agent process itself runs (`/system/static` `os.runtime`).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AgentRuntime {
    /// `native` | `wsl` | `container`
    pub kind: &'static str,
    pub wsl_version: Option<u8>,
    pub distro: Option<String>,
}

impl AgentRuntime {
    pub fn native() -> Self {
        Self { kind: "native", wsl_version: None, distro: None }
    }
}

/// WSL generation from `/proc/sys/kernel/osrelease`: WSL2 kernels say `microsoft-standard` /
/// `WSL2`; WSL1 reports a fake `…-Microsoft` release.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn wsl_version_from_osrelease(rel: &str) -> u8 {
    let l = rel.to_ascii_lowercase();
    if l.contains("wsl2") || l.contains("microsoft-standard") {
        2
    } else {
        1
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct FanReading {
    pub name: String,
    pub rpm: u32,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct WifiInfo {
    pub ssid: Option<String>,
    /// 0-100 %.
    pub signal: Option<u8>,
    pub bssid: Option<String>,
    pub radio: Option<String>,
    pub band: Option<String>,
    pub channel: Option<u32>,
    pub rx_mbps: Option<f64>,
    pub tx_mbps: Option<f64>,
    pub auth: Option<String>,
    pub state: Option<String>,
    pub interface: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ArpEntry {
    pub ip: String,
    pub mac: String,
    /// `dynamic` / `static` / `reachable` / `stale`…
    pub kind: String,
    pub iface: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct OsPretty {
    pub name: String,
    pub version: Option<String>,
    pub build: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileRoot {
    pub id: String,
    pub name: String,
    pub path: Option<String>,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub free: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PowerOp {
    Lock,
    Sleep,
    Hibernate,
    Restart,
    Shutdown,
    Logout,
    DisplayOff,
}

impl PowerOp {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "lock" => Self::Lock,
            "sleep" => Self::Sleep,
            "hibernate" => Self::Hibernate,
            "restart" | "reboot" => Self::Restart,
            "shutdown" => Self::Shutdown,
            "logout" | "signout" => Self::Logout,
            "display_off" | "display-off" => Self::DisplayOff,
            _ => return None,
        })
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lock => "lock",
            Self::Sleep => "sleep",
            Self::Hibernate => "hibernate",
            Self::Restart => "restart",
            Self::Shutdown => "shutdown",
            Self::Logout => "logout",
            Self::DisplayOff => "display_off",
        }
    }
    pub fn dangerous(self) -> bool {
        matches!(self, Self::Restart | Self::Shutdown | Self::Logout)
    }
}

/// An OS power plan / profile (Windows power scheme, Linux power-profiles-daemon profile).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PowerPlan {
    /// Windows scheme GUID or Linux profile name; pass back to `POST /power/plan`.
    pub id: String,
    pub name: String,
    pub active: bool,
}

/// `powercfg /list`: `Power Scheme GUID: <guid>  (<name>) *` (the label text is localized, the
/// GUID / parentheses / trailing `*` are not).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_powercfg_list(out: &str) -> Vec<PowerPlan> {
    out.lines()
        .filter_map(|l| {
            let l = l.trim();
            let (open, close) = (l.find('(')?, l.rfind(')')?);
            if close < open {
                return None;
            }
            let id = l[..open].split_whitespace().rev().find(|w| is_guid(w))?.to_lowercase();
            let name = l[open + 1..close].trim().to_string();
            Some(PowerPlan { id, name, active: l[close + 1..].trim_start().starts_with('*') })
        })
        .collect()
}

#[cfg_attr(not(windows), allow(dead_code))]
pub fn is_guid(s: &str) -> bool {
    let parts: Vec<&str> = s.split('-').collect();
    parts.len() == 5
        && parts.iter().zip([8, 4, 4, 4, 12]).all(|(p, n)| p.len() == n && p.chars().all(|c| c.is_ascii_hexdigit()))
}

/// `powerprofilesctl list`: profile headers are unindented-ish `name:` lines, the active one
/// prefixed with `* `; detail lines are indented further and contain a value after the colon.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_powerprofilesctl(out: &str) -> Vec<PowerPlan> {
    out.lines()
        .filter_map(|l| {
            let t = l.trim_end();
            let active = t.trim_start().starts_with('*');
            let body = t.trim_start().trim_start_matches('*').trim();
            let id = body.strip_suffix(':')?;
            if id.is_empty() || id.contains(char::is_whitespace) || l.starts_with("    ") {
                return None;
            }
            let name = id
                .split('-')
                .enumerate()
                .map(|(i, w)| {
                    let mut c = w.chars();
                    match (i, c.next()) {
                        (0, Some(f)) => f.to_uppercase().chain(c).collect::<String>(),
                        _ => w.to_string(),
                    }
                })
                .collect::<Vec<_>>()
                .join(" ");
            Some(PowerPlan { id: id.to_string(), name, active })
        })
        .collect()
}

/// Per-process extras gathered in one pass over the process table.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ProcExtra {
    pub threads: Option<u32>,
    pub priority: Option<crate::processes::Priority>,
    /// Windows 11 efficiency mode (EcoQoS) is on.
    pub efficiency: Option<bool>,
}

/// Executable metadata (version resource + code signature).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ExeMeta {
    pub description: Option<String>,
    pub version: Option<String>,
    /// Signer common name; `None` = unsigned / invalid signature.
    pub signer: Option<String>,
    /// Whether the signature could be checked at all.
    pub signed_known: bool,
}

/// Raw wake/sleep facts from the OS (`wake_sys()`); `powerinfo` turns them into `WakeInfo`.
#[derive(Debug, Clone, Default)]
pub struct WakeSys {
    /// `powercfg /lastwake` output (Windows).
    pub last_wake_text: Option<String>,
    /// (wake time ms, wake source text) of the last resume event.
    pub last_wake_event: Option<(i64, String)>,
    pub last_sleep_ms: Option<i64>,
    /// The wired adapter that would receive magic packets.
    pub nic: Option<NicWake>,
    /// "Allow wake timers" for (AC, DC): 0 = off, 1 = on, 2 = important timers only.
    pub timers_allowed: (Option<u32>, Option<u32>),
    /// Windows Fast Startup (hybrid shutdown) is on.
    pub fast_startup: Option<bool>,
    /// Pending wake timers set by anyone (including our own).
    pub timers: Vec<WakeTimerSys>,
}

#[derive(Debug, Clone, Default)]
pub struct NicWake {
    pub iface: String,
    pub mac: String,
    /// "Wake on Magic Packet" adapter setting (`None` = unknown / not exposed).
    pub magic: Option<bool>,
    /// The OS lets the adapter wake the machine.
    pub armed: bool,
}

#[derive(Debug, Clone, Default)]
pub struct WakeTimerSys {
    pub at_ms: i64,
    pub owner: String,
    pub reason: String,
}

/// The OS's own "restart required" flags.
#[derive(Debug, Clone, Default)]
pub struct RebootSys {
    pub reasons: Vec<&'static str>,
    pub since_ms: Option<i64>,
    pub updates: Vec<String>,
}

/// Keeps the machine awake while alive. Dropping it releases the request.
pub struct KeepAwake {
    pub(crate) _inner: Box<dyn Send + Sync>,
}

/// One kind of CPU core on a hybrid CPU (`system.cpu.clusters`).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CoreCluster {
    /// "Zen 5" / "Zen 5c", "P-core" / "E-core"…
    pub name: String,
    /// `performance` | `efficiency`
    pub kind: &'static str,
    pub cores: usize,
    /// Logical-processor indices into `cpu.per_core`.
    pub threads: Vec<usize>,
    pub max_mhz: Option<u32>,
}

/// Group physical cores `(efficiency class, logical indices)` into clusters, fastest first.
/// Empty for a homogeneous CPU (nothing worth showing).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn group_clusters(cores: &[(u8, Vec<usize>)], brand: &str) -> Vec<CoreCluster> {
    let mut classes: Vec<u8> = cores.iter().map(|c| c.0).collect();
    classes.sort_unstable_by(|a, b| b.cmp(a));
    classes.dedup();
    if classes.len() < 2 {
        return vec![];
    }
    let b = brand.to_ascii_lowercase();
    let (fast, slow) = if b.contains("intel") {
        ("P-core", "E-core")
    } else if b.contains("ryzen ai") {
        // Strix Point / Krackan Point (Ryzen AI 300): Zen 5 + Zen 5c.
        ("Zen 5", "Zen 5c")
    } else if b.contains("amd") || b.contains("ryzen") {
        ("Full-size cores", "Compact cores")
    } else {
        ("Performance cores", "Efficiency cores")
    };
    classes
        .iter()
        .enumerate()
        .map(|(i, class)| {
            let mut threads: Vec<usize> = cores.iter().filter(|c| c.0 == *class).flat_map(|c| c.1.iter().copied()).collect();
            threads.sort_unstable();
            let name = match i {
                0 => fast.to_string(),
                1 if classes.len() == 2 => slow.to_string(),
                _ => format!("{slow} (tier {i})"),
            };
            CoreCluster {
                name,
                kind: if i == 0 { "performance" } else { "efficiency" },
                cores: cores.iter().filter(|c| c.0 == *class).count(),
                threads,
                max_mhz: None,
            }
        })
        .collect()
}

/// Drive health (`disks[].smart`; the shape the System page reads).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SmartInfo {
    /// `healthy` | `warning` | `failing`
    pub status: &'static str,
    /// % of rated life used (NVMe "Percentage Used").
    pub wear_pct: Option<f64>,
    pub temp_c: Option<f64>,
    /// Uncorrected read errors (NVMe media errors / SATA reallocations).
    pub reallocated: Option<u64>,
    pub power_on_hours: Option<u64>,
    pub model: Option<String>,
    /// "NVMe" / "SATA" / "USB"…
    pub interface: Option<String>,
    pub written_bytes: Option<u64>,
    pub spare_pct: Option<f64>,
    pub unsafe_shutdowns: Option<u64>,
}

/// Health of one physical drive plus the volume mount points (`C:\`) that live on it.
#[derive(Debug, Clone, PartialEq)]
pub struct DriveHealth {
    pub mounts: Vec<String>,
    pub smart: SmartInfo,
}

/// Parse the Windows disk-health script output:
/// `{parts:[{l:"C", d:0}], disks:[{id:0, model, bus, health, wear, temp, hours, errs}]}`.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_disk_health(json: &str) -> Vec<DriveHealth> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json.trim()) else { return vec![] };
    // ConvertTo-Json turns a one-element array into an object.
    let list = |k: &str| -> Vec<serde_json::Value> {
        match &v[k] {
            serde_json::Value::Array(a) => a.clone(),
            serde_json::Value::Object(_) => vec![v[k].clone()],
            _ => vec![],
        }
    };
    let num = |x: &serde_json::Value| x.as_f64().or_else(|| x.as_str().and_then(|s| s.trim().parse().ok()));
    let parts = list("parts");
    list("disks")
        .iter()
        .filter_map(|d| {
            let id = num(&d["id"])? as i64;
            let status = match d["health"].as_str().unwrap_or("").to_ascii_lowercase().as_str() {
                "healthy" | "0" => "healthy",
                "warning" | "1" => "warning",
                "unhealthy" | "2" => "failing",
                _ => return None,
            };
            let mounts = parts
                .iter()
                .filter(|p| num(&p["d"]).map(|n| n as i64) == Some(id))
                .filter_map(|p| p["l"].as_str().filter(|l| l.len() == 1).map(|l| format!("{}:\\", l.to_ascii_uppercase())))
                .collect();
            let text = |k: &str| d[k].as_str().map(str::trim).filter(|s| !s.is_empty() && *s != "Unknown").map(String::from);
            Some(DriveHealth {
                mounts,
                smart: SmartInfo {
                    status,
                    wear_pct: num(&d["wear"]),
                    temp_c: num(&d["temp"]).filter(|t| *t > 0.0),
                    reallocated: num(&d["errs"]).map(|x| x as u64),
                    power_on_hours: num(&d["hours"]).map(|x| x as u64),
                    model: text("model"),
                    interface: text("bus"),
                    written_bytes: None,
                    spare_pct: None,
                    unsafe_shutdowns: None,
                },
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn wsl_versions() {
        assert_eq!(super::wsl_version_from_osrelease("5.15.167.4-microsoft-standard-WSL2"), 2);
        assert_eq!(super::wsl_version_from_osrelease("4.4.0-19041-Microsoft"), 1);
    }

    use super::*;

    #[test]
    fn clusters() {
        let cores: Vec<(u8, Vec<usize>)> = (0..12).map(|i| (if i < 4 { 1 } else { 0 }, vec![2 * i, 2 * i + 1])).collect();
        let c = group_clusters(&cores, "AMD Ryzen AI 9 HX 370 w/ Radeon 890M");
        assert_eq!(c.len(), 2);
        assert_eq!((c[0].name.as_str(), c[0].kind, c[0].cores), ("Zen 5", "performance", 4));
        assert_eq!(c[0].threads, (0..8).collect::<Vec<_>>());
        assert_eq!((c[1].name.as_str(), c[1].cores, c[1].threads.len()), ("Zen 5c", 8, 16));
        assert!(group_clusters(&[(0, vec![0, 1]), (0, vec![2, 3])], "Intel").is_empty());
    }

    #[test]
    fn disk_health() {
        let j = r#"{"parts":[{"l":"C","d":0},{"l":"D","d":0},{"l":"E","d":1}],"disks":[{"id":"0","model":"Samsung SSD 990 PRO 2TB","bus":"NVMe","health":"Healthy","wear":3,"temp":41,"hours":1200,"errs":0},{"id":"1","model":"USB","bus":"USB","health":"Warning","wear":null,"temp":0,"hours":null,"errs":null}]}"#;
        let v = parse_disk_health(j);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].mounts, ["C:\\", "D:\\"]);
        assert_eq!(v[0].smart.status, "healthy");
        assert_eq!(v[0].smart.wear_pct, Some(3.0));
        assert_eq!(v[0].smart.interface.as_deref(), Some("NVMe"));
        assert_eq!(v[1].smart.status, "warning");
        assert_eq!(v[1].smart.temp_c, None);
        // single disk: ConvertTo-Json emits objects, not arrays
        let one = parse_disk_health(r#"{"parts":{"l":"C","d":0},"disks":{"id":0,"health":"Unhealthy"}}"#);
        assert_eq!(one[0].smart.status, "failing");
        assert_eq!(one[0].mounts, ["C:\\"]);
    }

    #[test]
    fn powercfg_list() {
        let out = "\nExisting Power Schemes (* Active)\n-----------------------------------\nPower Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *\nPower Scheme GUID: 8C5E7FDA-E8BF-4A96-9A85-A6E23A8C635C  (High performance)\nGUID du mode de gestion de l'alimentation : a1841308-3541-4fab-bc81-f71556f20b4a  (Économie d'énergie)\n";
        let v = parse_powercfg_list(out);
        assert_eq!(v.len(), 3);
        assert_eq!(v[0], PowerPlan { id: "381b4222-f694-41f0-9685-ff5bb260df2e".into(), name: "Balanced".into(), active: true });
        assert_eq!(v[1].id, "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c");
        assert!(!v[1].active);
        assert_eq!(v[2].name, "Économie d'énergie");
        assert!(is_guid("381b4222-f694-41f0-9685-ff5bb260df2e"));
        assert!(!is_guid("381b4222-f694-41f0-9685"));
    }

    #[test]
    fn powerprofilesctl_list() {
        let out = "  performance:\n    CpuDriver:\tamd_pstate\n    Degraded:   no\n\n* balanced:\n    CpuDriver:\tamd_pstate\n    PlatformDriver:\tplatform_profile\n\n  power-saver:\n    CpuDriver:\tamd_pstate\n";
        let v = parse_powerprofilesctl(out);
        assert_eq!(v.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["performance", "balanced", "power-saver"]);
        assert!(v[1].active && !v[0].active);
        assert_eq!(v[2].name, "Power saver");
    }
}
