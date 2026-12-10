//! Live telemetry: the `system` topic, its 10-minute history and the static hardware inventory.
use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::Query;
use axum::routing::get;
use axum::Json;
use once_cell::sync::{Lazy, OnceCell};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sysinfo::{
    Components, DiskRefreshKind, Disks, Networks, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind, Users,
};

use crate::battery::BatteryInfo;
use crate::config::SystemConfig;
use crate::gpu::GpuInfo;
use crate::platform::{self, CoreCluster, DriveHealth, FanReading, SmartInfo};
use crate::util::{round, round32};

const HISTORY_MS: i64 = 10 * 60 * 1000;
/// Per-minute averages kept for the long-range history (battery / temps over a day).
const LONG_HISTORY_MS: i64 = 24 * 60 * 60 * 1000;
const LONG_BUCKET_MS: i64 = 60 * 1000;
/// 10-minute averages kept for a week (battery weekly view, memory trend); persisted.
const WEEK_HISTORY_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const WEEK_BUCKET_MS: i64 = 10 * 60 * 1000;
/// Max rows in the `processes` topic.
const PROC_TOPIC_LIMIT: usize = 150;
const DISK_REFRESH: Duration = Duration::from_secs(30);
const TEMP_REFRESH: Duration = Duration::from_secs(10);
const FAN_REFRESH: Duration = Duration::from_secs(4);
const BATTERY_REFRESH: Duration = Duration::from_secs(10);

// ───────────────────────────── shared sysinfo state ─────────────────────────────

/// One set of sysinfo collectors shared by telemetry and the process list (CPU% per process needs
/// two refreshes of the same `System`).
pub struct Sys {
    pub sys: System,
    pub users: Option<Users>,
    disks: Option<Disks>,
    nets: Option<Networks>,
    comps: Option<Components>,
    last_net: Instant,
    last_disks: Option<Instant>,
    /// Last disk I/O counter refresh (rates are bytes since then / elapsed).
    last_io: Option<Instant>,
    last_temp: Option<Instant>,
    cpu_temp: Option<f32>,
    last_fans: Option<Instant>,
    fans: Vec<FanReading>,
    last_gpu: Option<Instant>,
    gpus: Vec<GpuInfo>,
    last_battery: Option<Instant>,
    battery: Option<BatteryInfo>,
    /// Last full process refresh (the process API refreshes again if this is stale).
    pub last_procs: Option<Instant>,
    /// Time between the last two process refreshes (per-process disk rates = bytes / this).
    pub proc_dt: Option<Duration>,
    /// Per-process GPU % from the last refresh (empty where unsupported).
    pub proc_gpu: HashMap<u32, f64>,
    /// Threads / priority / efficiency per pid from the last refresh.
    pub proc_extra: HashMap<u32, platform::ProcExtra>,
}

static SYS: Lazy<Mutex<Option<Sys>>> = Lazy::new(|| {
    let sys = match System::new() {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!("sysinfo unavailable: {e}");
            return Mutex::new(None);
        }
    };
    Mutex::new(Some(Sys {
        sys,
        users: Users::new_with_refreshed_list().ok(),
        disks: Disks::new_with_refreshed_list().ok(),
        nets: Networks::new_with_refreshed_list().ok(),
        comps: Components::new_with_refreshed_list().ok(),
        last_net: Instant::now(),
        last_disks: Some(Instant::now()),
        last_io: None,
        last_temp: None,
        cpu_temp: None,
        last_fans: None,
        fans: vec![],
        last_gpu: None,
        gpus: vec![],
        last_battery: None,
        battery: None,
        last_procs: None,
        proc_dt: None,
        proc_gpu: HashMap::new(),
        proc_extra: HashMap::new(),
    }))
});

/// Run `f` with the shared collectors (blocking; call from `spawn_blocking`).
pub fn with_sys<R>(f: impl FnOnce(&mut Sys) -> R) -> Result<R, ApiError> {
    let mut g = SYS.lock();
    match g.as_mut() {
        Some(s) => Ok(f(s)),
        None => Err(ApiError::unsupported("system information on this OS")),
    }
}

pub fn process_refresh_kind() -> ProcessRefreshKind {
    ProcessRefreshKind::nothing()
        .with_cpu()
        .with_memory()
        .without_tasks()
        .with_exe(UpdateKind::OnlyIfNotSet)
        .with_user(UpdateKind::OnlyIfNotSet)
        .with_disk_usage()
}

impl Sys {
    pub fn refresh_processes(&mut self) {
        self.sys.refresh_processes_specifics(ProcessesToUpdate::All, true, process_refresh_kind());
        let now = Instant::now();
        self.proc_dt = self.last_procs.map(|t| now - t);
        self.last_procs = Some(now);
        self.proc_gpu = platform::process_gpu();
        self.proc_extra = platform::process_extras();
    }

    pub fn user_name(&self, p: &sysinfo::Process) -> Option<String> {
        let uid = p.user_id()?;
        self.users.as_ref()?.get_user_by_id(uid).map(|u| u.name().to_string())
    }
}

// ───────────────────────────── sample types ─────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct CpuSample {
    pub usage: f64,
    pub per_core: Vec<f64>,
    pub freq_mhz: u64,
    pub name: String,
    pub cores: Option<usize>,
    pub threads: usize,
    pub temp_c: Option<f64>,
    /// Effective clock per logical CPU (Windows PDH, Linux cpufreq; omitted elsewhere / while idle).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub per_core_mhz: Vec<u32>,
    /// Core kinds on a hybrid CPU (Windows; omitted when every core is the same).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub clusters: Vec<CoreCluster>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MemSample {
    pub used: u64,
    pub total: u64,
    pub available: u64,
    pub percent: f64,
    pub swap_used: u64,
    pub swap_total: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskSample {
    pub name: String,
    pub mount: String,
    pub used: u64,
    pub total: u64,
    pub fs: String,
    pub removable: bool,
    /// Bytes/s read and written since the previous sample (0 when the OS doesn't report it).
    pub read_bytes_s: u64,
    pub write_bytes_s: u64,
    /// Health of the physical drive this volume is on (Windows; refreshed every 30 min).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub smart: Option<SmartInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskIo {
    pub read_bytes_s: u64,
    pub write_bytes_s: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetSample {
    pub rx_bps: u64,
    pub tx_bps: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct TopProc {
    pub pid: u32,
    pub name: String,
    /// % of the whole machine (0-100).
    pub cpu: f64,
    pub mem: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Top {
    pub cpu: Vec<TopProc>,
    pub mem: Vec<TopProc>,
    /// Busiest GPU users (Windows GPU Engine counters; omitted elsewhere).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub gpu: Vec<GpuProc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GpuProc {
    pub pid: u32,
    pub name: String,
    /// % (busiest engine type).
    pub gpu: f64,
    /// Dedicated VRAM bytes when NVML reports it.
    pub vram: Option<u64>,
}

/// Drive health from the last 30-minute probe.
static DISK_HEALTH: Lazy<Mutex<Vec<DriveHealth>>> = Lazy::new(Default::default);

fn smart_for(health: &[DriveHealth], mount: &str) -> Option<SmartInfo> {
    health.iter().find(|h| h.mounts.iter().any(|m| m.eq_ignore_ascii_case(mount))).map(|h| h.smart.clone())
}

#[derive(Debug, Clone, Serialize)]
pub struct LoadAvg {
    pub one: f64,
    pub five: f64,
    pub fifteen: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Sample {
    pub ts: i64,
    pub cpu: CpuSample,
    pub mem: MemSample,
    pub gpu: Vec<GpuInfo>,
    pub disks: Vec<DiskSample>,
    /// Sum over `disks`.
    pub disk_io: DiskIo,
    pub net: NetSample,
    pub battery: Option<BatteryInfo>,
    pub fans: Vec<FanReading>,
    pub uptime_s: u64,
    pub process_count: usize,
    pub load: Option<LoadAvg>,
    pub top: Top,
    /// Seconds since the last keyboard / mouse input (Windows, macOS; `null` elsewhere).
    pub idle_s: Option<u64>,
}

/// Compact history point.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default)]
pub struct HistPoint {
    pub ts: i64,
    pub cpu: f64,
    pub mem: f64,
    pub cpu_temp: Option<f64>,
    pub gpu: Option<f64>,
    pub gpu_temp: Option<f64>,
    pub gpu_power: Option<f64>,
    pub rx_bps: f64,
    pub tx_bps: f64,
    pub battery: Option<f64>,
    pub battery_w: Option<f64>,
    /// Disk bytes/s (all disks).
    pub disk_read: f64,
    pub disk_write: f64,
    /// Fan speeds (rpm) when the platform reports them.
    #[serde(default)]
    pub cpu_fan_rpm: Option<f64>,
    #[serde(default)]
    pub gpu_fan_rpm: Option<f64>,
}

/// (cpu, gpu) fan rpm from the fan list: by name, else the first fan is the CPU fan.
fn fan_pair(fans: &[FanReading]) -> (Option<f64>, Option<f64>) {
    let find = |k: &str| fans.iter().find(|f| f.name.to_ascii_lowercase().contains(k)).map(|f| f.rpm as f64);
    let gpu = find("gpu");
    let cpu = find("cpu").or_else(|| if gpu.is_none() { fans.first().map(|f| f.rpm as f64) } else { None });
    (cpu, gpu)
}

impl HistPoint {
    fn from_sample(s: &Sample) -> Self {
        let g = s.gpu.first();
        Self {
            ts: s.ts,
            cpu: s.cpu.usage,
            mem: s.mem.percent,
            cpu_temp: s.cpu.temp_c,
            gpu: g.and_then(|g| g.usage),
            gpu_temp: g.and_then(|g| g.temp_c),
            gpu_power: g.and_then(|g| g.power_w),
            rx_bps: s.net.rx_bps as f64,
            tx_bps: s.net.tx_bps as f64,
            battery: s.battery.as_ref().map(|b| b.percent),
            battery_w: s.battery.as_ref().and_then(|b| b.power_w),
            disk_read: s.disk_io.read_bytes_s as f64,
            disk_write: s.disk_io.write_bytes_s as f64,
            cpu_fan_rpm: fan_pair(&s.fans).0,
            gpu_fan_rpm: fan_pair(&s.fans).1,
        }
    }
}

static HISTORY: Lazy<Mutex<VecDeque<HistPoint>>> = Lazy::new(|| Mutex::new(VecDeque::with_capacity(400)));
static LONG_HISTORY: Lazy<Mutex<VecDeque<HistPoint>>> = Lazy::new(|| Mutex::new(VecDeque::with_capacity(1500)));
static LATEST: Lazy<Mutex<Option<Sample>>> = Lazy::new(|| Mutex::new(None));
static WEEK_HISTORY: Lazy<Mutex<VecDeque<HistPoint>>> = Lazy::new(|| Mutex::new(VecDeque::with_capacity(1100)));
static WEEK_PATH: OnceCell<std::path::PathBuf> = OnceCell::new();

/// Week-tier points (10-minute averages) plus the per-minute points newer than the last of them,
/// oldest first: the longest history the agent has (memory trend).
pub fn long_points(since_ms: i64) -> Vec<HistPoint> {
    let mut v: Vec<HistPoint> = WEEK_HISTORY.lock().iter().filter(|p| p.ts >= since_ms).copied().collect();
    let last = v.last().map(|p| p.ts).unwrap_or(i64::MIN);
    v.extend(LONG_HISTORY.lock().iter().filter(|p| p.ts > last && p.ts >= since_ms).copied());
    v
}

/// Fold the per-minute points of the last 10 minutes into the week ring (and persist it).
fn roll_week(now: i64) {
    let mut week = WEEK_HISTORY.lock();
    let last = week.back().map(|p| p.ts).unwrap_or(now - WEEK_BUCKET_MS);
    if now - last < WEEK_BUCKET_MS {
        return;
    }
    let recent: Vec<HistPoint> = LONG_HISTORY.lock().iter().filter(|p| p.ts > last).copied().collect();
    if let Some(p) = downsample(&recent, 1).pop() {
        week.push_back(p);
    }
    let cutoff = now - WEEK_HISTORY_MS;
    while week.front().map(|p| p.ts < cutoff).unwrap_or(false) {
        week.pop_front();
    }
    if let Some(path) = WEEK_PATH.get() {
        crate::util::save_json(path, &week.iter().copied().collect::<Vec<_>>());
    }
}

/// Average buckets so the client gets at most `points` entries.
pub fn downsample(src: &[HistPoint], points: usize) -> Vec<HistPoint> {
    if points == 0 || src.len() <= points {
        return src.to_vec();
    }
    let bucket = src.len().div_ceil(points);
    src.chunks(bucket)
        .map(|c| {
            let n = c.len() as f64;
            let avg = |f: fn(&HistPoint) -> f64| c.iter().map(f).sum::<f64>() / n;
            let avg_opt = |f: fn(&HistPoint) -> Option<f64>| {
                let v: Vec<f64> = c.iter().filter_map(f).collect();
                (!v.is_empty()).then(|| v.iter().sum::<f64>() / v.len() as f64)
            };
            HistPoint {
                ts: c[c.len() - 1].ts,
                cpu: round(avg(|p| p.cpu), 1),
                mem: round(avg(|p| p.mem), 1),
                cpu_temp: avg_opt(|p| p.cpu_temp).map(|x| round(x, 1)),
                gpu: avg_opt(|p| p.gpu).map(|x| round(x, 1)),
                gpu_temp: avg_opt(|p| p.gpu_temp).map(|x| round(x, 1)),
                gpu_power: avg_opt(|p| p.gpu_power).map(|x| round(x, 1)),
                rx_bps: avg(|p| p.rx_bps).round(),
                tx_bps: avg(|p| p.tx_bps).round(),
                battery: avg_opt(|p| p.battery).map(|x| round(x, 1)),
                battery_w: avg_opt(|p| p.battery_w).map(|x| round(x, 1)),
                disk_read: avg(|p| p.disk_read).round(),
                disk_write: avg(|p| p.disk_write).round(),
                cpu_fan_rpm: avg_opt(|p| p.cpu_fan_rpm).map(f64::round),
                gpu_fan_rpm: avg_opt(|p| p.gpu_fan_rpm).map(f64::round),
            }
        })
        .collect()
}

/// Mean spacing between points (ms), or `fallback` when there are fewer than two.
fn interval_of(pts: &[HistPoint], fallback: i64) -> i64 {
    match (pts.first(), pts.last()) {
        (Some(a), Some(b)) if pts.len() > 1 => (b.ts - a.ts) / (pts.len() as i64 - 1),
        _ => fallback,
    }
}

// ───────────────────────────── sampling ─────────────────────────────

pub(crate) fn skip_net_iface(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n == "lo"
        || n.starts_with("loopback")
        || n.contains("vethernet")
        || n.starts_with("veth")
        || n.starts_with("docker")
        || n.starts_with("br-")
        || n.contains("filter")
        || n.contains("wfp")
        || n.contains("qos")
        || n.contains("npcap")
        || n.contains("teredo")
        || n.contains("isatap")
        || n.contains("pseudo")
        || n.contains("kernel debug")
}

fn skip_disk(fs: &str, mount: &str, total: u64) -> bool {
    if total == 0 {
        return true;
    }
    let fs = fs.to_ascii_lowercase();
    if matches!(fs.as_str(), "tmpfs" | "devtmpfs" | "squashfs" | "overlay" | "ramfs" | "proc" | "sysfs" | "cgroup2") {
        return true;
    }
    ["/snap", "/run", "/dev", "/proc", "/sys", "/usr/lib/wsl", "/mnt/wslg", "/init", "/var/lib/docker", "/boot/efi"]
        .iter()
        .any(|p| mount == *p || mount.starts_with(&format!("{p}/")))
}

/// Prefer a package-level CPU sensor; on Windows fall back to the ACPI thermal zone.
fn pick_cpu_temp(comps: &Components) -> Option<f32> {
    let mut best: Option<(u8, f32)> = None;
    for c in comps.iter() {
        let Some(t) = c.temperature() else { continue };
        if !(1.0..=125.0).contains(&t) {
            continue;
        }
        let l = c.label().to_ascii_lowercase();
        let rank = if l.contains("tctl") || l.contains("tdie") || l.contains("package") {
            4
        } else if l.contains("k10temp") || l.contains("coretemp") || l.contains("zenpower") {
            3
        } else if l.contains("cpu") {
            2
        } else if cfg!(windows) && (l.contains("thermal") || l.contains("tz") || l.contains("acpi")) {
            1
        } else {
            continue;
        };
        if best.map(|(r, bt)| rank > r || (rank == r && t > bt)).unwrap_or(true) {
            best = Some((rank, t));
        }
    }
    best.map(|(_, t)| t)
}

/// Running executables keyed by lower-case name → (display name, one pid).
fn process_names(sys: &System) -> HashMap<String, (String, u32)> {
    let mut m = HashMap::new();
    for (pid, p) in sys.processes() {
        if p.thread_kind().is_some() {
            continue; // Linux threads
        }
        let name = p.name().to_string_lossy().into_owned();
        if name.is_empty() {
            continue;
        }
        m.entry(name.to_lowercase()).or_insert((name, pid.as_u32()));
    }
    m
}

/// `(event, name, pid)` for executables that appeared (`start`) or disappeared (`exit`).
fn diff_names(prev: &HashMap<String, (String, u32)>, cur: &HashMap<String, (String, u32)>) -> Vec<(&'static str, String, u32)> {
    let mut out: Vec<(&'static str, String, u32)> =
        cur.iter().filter(|(k, _)| !prev.contains_key(*k)).map(|(_, (n, p))| ("start", n.clone(), *p)).collect();
    out.extend(prev.iter().filter(|(k, _)| !cur.contains_key(*k)).map(|(_, (n, p))| ("exit", n.clone(), *p)));
    out.sort_by(|a, b| a.0.cmp(b.0).reverse().then_with(|| a.1.cmp(&b.1)));
    out
}

fn sample(cfg: &SystemConfig, active: bool) -> Option<Sample> {
    let mut g = SYS.lock();
    let s = g.as_mut()?;
    let now = Instant::now();

    s.sys.refresh_cpu_all();
    s.sys.refresh_memory();
    s.refresh_processes();

    // CPU
    let cpus = s.sys.cpus();
    let threads = cpus.len().max(1);
    let per_core: Vec<f64> = cpus.iter().map(|c| round32(c.cpu_usage_clamped(), 1)).collect();
    let freq_mhz = cpus.iter().map(|c| c.frequency()).max().unwrap_or(0);
    let name = cpus.first().map(|c| c.brand().trim().to_string()).unwrap_or_default();

    if s.last_temp.map(|t| now - t >= TEMP_REFRESH).unwrap_or(true) {
        s.last_temp = Some(now);
        s.cpu_temp = platform::cpu_temp_hw().or_else(|| {
            let comps = s.comps.as_mut()?;
            comps.refresh(false);
            pick_cpu_temp(comps)
        });
    }

    // Memory
    let total = s.sys.total_memory();
    let available = s.sys.available_memory();
    let used = total.saturating_sub(available);
    let mem = MemSample {
        used,
        total,
        available,
        percent: if total > 0 { round(used as f64 * 100.0 / total as f64, 1) } else { 0.0 },
        swap_used: s.sys.used_swap(),
        swap_total: s.sys.total_swap(),
    };

    // Disks: full refresh (space + list) every 30 s, I/O counters every sample.
    let io_secs = s.last_io.map(|t| (now - t).as_secs_f64()).filter(|x| *x > 0.05);
    if let Some(d) = s.disks.as_mut() {
        if s.last_disks.map(|t| now - t >= DISK_REFRESH).unwrap_or(true) {
            d.refresh(true);
            s.last_disks = Some(now);
        } else {
            let kind = DiskRefreshKind::nothing().with_io_usage();
            for disk in d.iter_mut() {
                disk.refresh_specifics(kind);
            }
        }
        s.last_io = Some(now);
    }
    let rate = |bytes: u64| io_secs.map(|secs| (bytes as f64 / secs) as u64).unwrap_or(0);
    let health = DISK_HEALTH.lock().clone();
    let mut disks: Vec<DiskSample> = Vec::new();
    if let Some(d) = s.disks.as_ref() {
        for disk in d.iter() {
            let mount = disk.mount_point().to_string_lossy().to_string();
            let fs = disk.file_system().to_string_lossy().to_string();
            let total = disk.total_space();
            if skip_disk(&fs, &mount, total) {
                continue;
            }
            let name = disk.name().to_string_lossy().to_string();
            // Same device mounted twice (bind mounts): keep the shortest mount point.
            if let Some(existing) = disks.iter_mut().find(|x| !name.is_empty() && x.name == name && x.total == total) {
                if mount.len() < existing.mount.len() {
                    existing.mount = mount;
                }
                continue;
            }
            let io = disk.usage();
            disks.push(DiskSample {
                name,
                smart: smart_for(&health, &mount),
                mount,
                used: total.saturating_sub(disk.available_space()),
                total,
                fs,
                removable: disk.is_removable(),
                read_bytes_s: rate(io.read_bytes),
                write_bytes_s: rate(io.written_bytes),
            });
        }
    }
    let disk_io = DiskIo {
        read_bytes_s: disks.iter().map(|d| d.read_bytes_s).sum(),
        write_bytes_s: disks.iter().map(|d| d.write_bytes_s).sum(),
    };

    // Network throughput
    let mut net = NetSample { rx_bps: 0, tx_bps: 0 };
    if let Some(n) = s.nets.as_mut() {
        n.refresh(true);
        let secs = (now - s.last_net).as_secs_f64().max(0.2);
        s.last_net = now;
        let (mut rx, mut tx) = (0u64, 0u64);
        for (name, data) in n.iter() {
            if skip_net_iface(&name.to_string_lossy()) {
                continue;
            }
            rx += data.received();
            tx += data.transmitted();
        }
        net = NetSample { rx_bps: (rx as f64 * 8.0 / secs) as u64, tx_bps: (tx as f64 * 8.0 / secs) as u64 };
    }

    // GPU: NVML queries can keep the dGPU out of D3cold, so poll it slowly when nobody watches.
    let gpu_due = match s.last_gpu {
        None => true,
        Some(t) if active => now - t >= Duration::from_millis(cfg.telemetry.interval_ms.saturating_sub(200)),
        Some(t) => now - t >= Duration::from_secs(cfg.telemetry.gpu_idle_poll_s.max(5)),
    };
    let poll_gpu = gpu_due;

    if s.last_fans.map(|t| now - t >= FAN_REFRESH).unwrap_or(true) {
        s.last_fans = Some(now);
        s.fans = platform::fans();
    }
    if s.last_battery.map(|t| now - t >= BATTERY_REFRESH || active).unwrap_or(true) {
        s.last_battery = Some(now);
        s.battery = crate::battery::read();
    }

    // Top consumers
    let mut procs: Vec<TopProc> = s
        .sys
        .processes()
        .values()
        .filter(|p| p.pid().as_u32() != 0)
        .map(|p| TopProc {
            pid: p.pid().as_u32(),
            name: p.name().to_string_lossy().to_string(),
            cpu: round(p.cpu_usage() as f64 / threads as f64, 1),
            mem: p.memory(),
        })
        .collect();
    let process_count = procs.len();
    procs.sort_by(|a, b| b.cpu.total_cmp(&a.cpu));
    let top_cpu: Vec<TopProc> = procs.iter().take(5).cloned().collect();
    procs.sort_by(|a, b| b.mem.cmp(&a.mem));
    let top_mem: Vec<TopProc> = procs.into_iter().take(5).collect();
    let mut top_gpu: Vec<GpuProc> = s
        .proc_gpu
        .iter()
        .filter(|(_, g)| **g >= 0.5)
        .filter_map(|(pid, g)| {
            let p = s.sys.process(sysinfo::Pid::from_u32(*pid))?;
            Some(GpuProc { pid: *pid, name: p.name().to_string_lossy().to_string(), gpu: round(*g, 1), vram: None })
        })
        .collect();
    top_gpu.sort_by(|a, b| b.gpu.total_cmp(&a.gpu));
    top_gpu.truncate(5);

    let load = if cfg!(unix) {
        System::load_average().ok().map(|l| LoadAvg { one: round(l.one, 2), five: round(l.five, 2), fifteen: round(l.fifteen, 2) })
    } else {
        None
    };

    let clusters = platform::cpu_clusters(&name);
    let mut out = Sample {
        ts: now_ms(),
        cpu: CpuSample {
            usage: round32(s.sys.global_cpu_usage().clamp(0.0, 100.0), 1),
            per_core,
            freq_mhz,
            name,
            cores: System::physical_core_count().ok(),
            threads,
            temp_c: s.cpu_temp.map(|t| round32(t, 1)),
            per_core_mhz: if active { platform::cpu_core_mhz() } else { vec![] },
            clusters,
        },
        mem,
        gpu: vec![],
        disks,
        disk_io,
        net,
        battery: s.battery.clone(),
        fans: s.fans.clone(),
        uptime_s: System::uptime().unwrap_or(0),
        process_count,
        load,
        top: Top { cpu: top_cpu, mem: top_mem, gpu: top_gpu },
        idle_s: platform::idle_seconds(),
    };
    // Release the sysinfo lock before the (possibly slow) GPU query.
    let cached_gpus = s.gpus.clone();
    if poll_gpu {
        s.last_gpu = Some(now);
    }
    drop(g);
    out.gpu = if poll_gpu {
        let gpus = crate::gpu::read();
        if let Some(s) = SYS.lock().as_mut() {
            s.gpus = gpus.clone();
        }
        if active && !out.top.gpu.is_empty() {
            let vram = crate::gpu::proc_vram();
            for p in &mut out.top.gpu {
                p.vram = vram.get(&p.pid).copied();
            }
        }
        gpus
    } else {
        cached_gpus
    };
    Some(out)
}

trait CpuExt {
    fn cpu_usage_clamped(&self) -> f32;
}
impl CpuExt for sysinfo::Cpu {
    fn cpu_usage_clamped(&self) -> f32 {
        self.usage().clamp(0.0, 100.0)
    }
}

pub fn latest() -> Option<Sample> {
    LATEST.lock().clone()
}

// ───────────────────────────── static inventory ─────────────────────────────

static STATIC_INFO: OnceCell<Value> = OnceCell::new();

fn build_static() -> Value {
    let (cpu_name, cpu_vendor, threads, total_mem, total_swap) = with_sys(|s| {
        s.sys.refresh_cpu_all();
        s.sys.refresh_memory();
        let c = s.sys.cpus();
        (
            c.first().map(|c| c.brand().trim().to_string()).unwrap_or_default(),
            c.first().map(|c| c.vendor_id().to_string()).unwrap_or_default(),
            c.len(),
            s.sys.total_memory(),
            s.sys.total_swap(),
        )
    })
    .unwrap_or_default();

    let mut gpus: Vec<Value> = Vec::new();
    for g in crate::gpu::read() {
        gpus.push(json!({"name": g.name, "vram": g.mem_total, "vendor": "NVIDIA", "source": g.source}));
    }
    if let Ok(list) = sysinfo::Gpus::new_with_refreshed_list() {
        for g in list.iter() {
            let Some(model) = g.model().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else { continue };
            let dup = gpus.iter().any(|x| {
                x["name"].as_str().map(|n| n.eq_ignore_ascii_case(&model) || model.contains(n) || n.contains(&model)).unwrap_or(false)
            });
            if !dup {
                gpus.push(json!({"name": model, "vram": g.total_memory(), "vendor": g.vendor(), "source": "sysinfo"}));
            }
        }
    }

    let os = platform::os_pretty();
    json!({
        "hostname": ao_core::os::hostname(),
        "os": {
            "family": ao_core::os::OS,
            "name": os.as_ref().map(|o| o.name.clone()).or_else(|| System::long_os_version().ok()),
            "version": os.as_ref().and_then(|o| o.version.clone()).or_else(|| System::os_version().ok()),
            "build": os.as_ref().and_then(|o| o.build.clone()),
            "kernel": System::kernel_version().ok(),
            "arch": System::cpu_arch(),
            "wsl": ao_core::os::is_wsl(),
            "runtime": platform::agent_runtime(),
            // The Windows host when the agent runs inside WSL isn't readable from the guest cheaply.
            "host_os": Value::Null,
        },
        "machine": {
            "vendor": sysinfo::Product::vendor_name().ok().filter(|s| !s.trim().is_empty()),
            "model": sysinfo::Product::name().ok().filter(|s| !s.trim().is_empty()),
            "family": sysinfo::Product::family().ok().filter(|s| !s.trim().is_empty()),
            "bios": platform::bios_version(),
        },
        "cpu": {
            "name": cpu_name,
            "vendor": cpu_vendor,
            "cores": System::physical_core_count().ok(),
            "threads": threads,
        },
        "memory": { "total": total_mem, "swap_total": total_swap },
        "gpus": gpus,
        "boot_time_ms": System::boot_time().ok().map(crate::util::secs_to_ms),
        "agent_pid": std::process::id(),
    })
}

// ───────────────────────────── HTTP ─────────────────────────────

#[derive(Deserialize, Default)]
struct HistoryQuery {
    /// Max points returned (default 150).
    points: Option<usize>,
    /// Only points newer than this (ms).
    since: Option<i64>,
    /// How far back (ms). ≤ 10 min uses the 2 s ring; up to 24 h uses per-minute averages; longer
    /// (up to 7 days) uses 10-minute averages.
    window_ms: Option<i64>,
}

async fn get_system() -> ApiResult<Json<Value>> {
    match latest() {
        Some(s) => Ok(Json(serde_json::to_value(s).map_err(|e| ApiError::internal(e.to_string()))?)),
        None => Err(ApiError::Conflict("first sample not ready yet".into())),
    }
}

async fn get_history(Query(q): Query<HistoryQuery>) -> Json<Value> {
    Json(history_json(&q))
}

/// The `GET /system/history` body (also the read-only `system.history` action).
fn history_json(q: &HistoryQuery) -> Value {
    let window = q.window_ms.unwrap_or(HISTORY_MS).clamp(10_000, WEEK_HISTORY_MS);
    let cutoff = now_ms() - window;
    let keep = |p: &&HistPoint| p.ts > cutoff && q.since.map(|s| p.ts > s).unwrap_or(true);
    let (pts, base_interval): (Vec<HistPoint>, i64) = if window <= HISTORY_MS {
        let h = HISTORY.lock();
        let v: Vec<HistPoint> = h.iter().filter(keep).copied().collect();
        let i = interval_of(&v, 2000);
        (v, i)
    } else if window > LONG_HISTORY_MS {
        let mut v: Vec<HistPoint> = WEEK_HISTORY.lock().iter().filter(keep).copied().collect();
        // The bucket in progress, so the chart reaches "now".
        let last = v.last().map(|p| p.ts).unwrap_or(cutoff);
        let recent: Vec<HistPoint> = LONG_HISTORY.lock().iter().filter(|p| p.ts > last).filter(keep).copied().collect();
        v.extend(downsample(&recent, 1));
        (v, WEEK_BUCKET_MS)
    } else {
        let h = LONG_HISTORY.lock();
        (h.iter().filter(keep).copied().collect(), LONG_BUCKET_MS)
    };
    let points = q.points.unwrap_or(150).clamp(1, 1500);
    let out = downsample(&pts, points);
    let interval = interval_of(&out, base_interval);
    // `fan_cpu` / `fan_gpu` are aliases of `cpu_fan_rpm` / `gpu_fan_rpm` (both names are read by the UI).
    let out: Vec<Value> = out
        .iter()
        .map(|p| {
            let mut v = serde_json::to_value(p).unwrap_or(Value::Null);
            if let Some(o) = v.as_object_mut() {
                o.insert("fan_cpu".into(), json!(p.cpu_fan_rpm));
                o.insert("fan_gpu".into(), json!(p.gpu_fan_rpm));
            }
            v
        })
        .collect();
    json!({ "window_ms": window, "interval_ms": interval, "points": out })
}

async fn get_static() -> ApiResult<Json<Value>> {
    if let Some(v) = STATIC_INFO.get() {
        return Ok(Json(v.clone()));
    }
    let v = crate::util::blocking(|| Ok(build_static())).await?;
    let _ = STATIC_INFO.set(v.clone());
    Ok(Json(v))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/system", get(get_system))
        .route("/system/history", get(get_history))
        .route("/system/static", get(get_static))
}

// ───────────────────────────── loop ─────────────────────────────

pub fn start(ctx: &Ctx) {
    ctx.set_cap("system", SYS.lock().is_some());
    let week_path = ctx.paths().sub("system").join("history-week.json");
    if let Some(v) = crate::util::load_json::<Vec<HistPoint>>(&week_path) {
        let cutoff = now_ms() - WEEK_HISTORY_MS;
        WEEK_HISTORY.lock().extend(v.into_iter().filter(|p| p.ts >= cutoff));
    }
    let _ = WEEK_PATH.set(week_path);
    ctx.actions().register(
        ao_core::actions::spec("system.history", "Read system metric history (same body as GET /system/history; read-only)")
            .args(json!({ "window_ms": "10000-604800000 (default 600000)", "points": "1-1500 (default 150)", "since": "ms (optional)" })),
        |_ctx, v| async move { Ok(history_json(&crate::util::args::<HistoryQuery>(v)?)) },
    );
    // Drive health (SMART-ish reliability counters) changes slowly: probe every 30 min.
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            let h = platform::disk_health().await;
            *DISK_HEALTH.lock() = h;
            tokio::time::sleep(Duration::from_secs(30 * 60)).await;
        }
    });
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut caps_done = false;
        // Prime CPU counters (usage needs two samples).
        let _ = tokio::task::spawn_blocking(|| {
            let _ = with_sys(|s| {
                s.sys.refresh_cpu_all();
                s.refresh_processes();
            });
        })
        .await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        let mut prev_names: Option<HashMap<String, (String, u32)>> = None;
        loop {
            let cfg: SystemConfig = ctx.module_config(crate::config::SECTION);
            let active = ctx.hub().receiver_count() > 0;
            let c2 = cfg.clone();
            let sample = tokio::task::spawn_blocking(move || sample(&c2, active)).await.ok().flatten();
            if let Some(s) = sample {
                if !caps_done {
                    caps_done = true;
                    ctx.set_cap("gpu", !s.gpu.is_empty());
                    ctx.set_cap("battery", s.battery.is_some());
                    ctx.set_cap("fans", !s.fans.is_empty());
                    #[cfg(windows)]
                    if s.battery.as_ref().map(|b| b.cycles.is_none() || b.design_wh.is_none()).unwrap_or(false) {
                        tokio::spawn(async {
                            loop {
                                crate::battery::refresh_wmi().await;
                                tokio::time::sleep(Duration::from_secs(30 * 60)).await;
                            }
                        });
                    }
                } else if !s.gpu.is_empty() {
                    // The dGPU can appear later (leaving Eco mode).
                    ctx.set_cap("gpu", true);
                }
                {
                    let mut h = HISTORY.lock();
                    h.push_back(HistPoint::from_sample(&s));
                    let cutoff = s.ts - HISTORY_MS;
                    while h.front().map(|p| p.ts < cutoff).unwrap_or(false) {
                        h.pop_front();
                    }
                    // Roll the last minute into the long-range ring.
                    let mut long = LONG_HISTORY.lock();
                    let last_long = long.back().map(|p| p.ts).unwrap_or(s.ts - LONG_BUCKET_MS);
                    if s.ts - last_long >= LONG_BUCKET_MS {
                        let recent: Vec<HistPoint> = h.iter().filter(|p| p.ts > last_long).copied().collect();
                        if let Some(p) = downsample(&recent, 1).pop() {
                            long.push_back(p);
                        }
                        let cutoff = s.ts - LONG_HISTORY_MS;
                        while long.front().map(|p| p.ts < cutoff).unwrap_or(false) {
                            long.pop_front();
                        }
                        drop(long);
                        roll_week(s.ts);
                    }
                }
                ctx.hub().publish("system", &s);
                *LATEST.lock() = Some(s);
                // App start/exit events (by executable name) for automations / the timeline.
                if let Ok(Ok(names)) = tokio::task::spawn_blocking(|| with_sys(|s| process_names(&s.sys))).await {
                    if let Some(prev) = &prev_names {
                        for (event, name, pid) in diff_names(prev, &names).into_iter().take(20) {
                            let verb = if event == "start" { "started" } else { "exited" };
                            ctx.hub().emit("process", json!({ "event": event, "name": name, "pid": pid, "title": format!("{name} {verb}") }));
                        }
                    }
                    prev_names = Some(names);
                }
                // Per-process history / baselines, plus the live process list while someone is
                // connected (it's ~150 rows).
                if let Ok(Some(v)) = tokio::task::spawn_blocking(move || crate::processes::tick(active, PROC_TOPIC_LIMIT)).await {
                    ctx.hub().publish("processes", &v);
                }
            }
            let ms = if active { cfg.telemetry.interval_ms } else { cfg.telemetry.idle_interval_ms };
            tokio::time::sleep(Duration::from_millis(ms.clamp(500, 60_000))).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_diff() {
        let m = |v: &[(&str, u32)]| v.iter().map(|(n, p)| (n.to_lowercase(), (n.to_string(), *p))).collect::<HashMap<_, _>>();
        let prev = m(&[("explorer.exe", 1), ("Steam.exe", 2)]);
        let cur = m(&[("explorer.exe", 1), ("chrome.exe", 3)]);
        let d = diff_names(&prev, &cur);
        assert_eq!(d, vec![("start", "chrome.exe".to_string(), 3), ("exit", "Steam.exe".to_string(), 2)]);
    }

    #[test]
    fn downsample_averages() {
        let src: Vec<HistPoint> =
            (0..10).map(|i| HistPoint { ts: i, cpu: i as f64, gpu: (i % 2 == 0).then_some(10.0), ..Default::default() }).collect();
        let d = downsample(&src, 5);
        assert_eq!(d.len(), 5);
        assert_eq!(d[0].cpu, 0.5);
        assert_eq!(d[0].ts, 1);
        assert_eq!(d[0].gpu, Some(10.0));
        assert_eq!(downsample(&src, 50).len(), 10);
        let f = |n: &str, rpm| FanReading { name: n.into(), rpm };
        assert_eq!(fan_pair(&[f("CPU", 2000), f("GPU", 3000)]), (Some(2000.0), Some(3000.0)));
        assert_eq!(fan_pair(&[f("Left side", 1200)]), (Some(1200.0), None));
        assert_eq!(fan_pair(&[]), (None, None));
        assert_eq!(interval_of(&d, 7), 2);
        assert_eq!(interval_of(&d[..1], 7), 7);
    }

    #[test]
    fn disk_and_iface_filters() {
        assert!(skip_disk("tmpfs", "/tmp", 10));
        assert!(skip_disk("ext4", "/usr/lib/wsl/drivers", 10));
        assert!(!skip_disk("ext4", "/", 10));
        assert!(!skip_disk("NTFS", "C:\\", 10));
        assert!(skip_net_iface("lo"));
        assert!(skip_net_iface("vEthernet (WSL)"));
        assert!(!skip_net_iface("Wi-Fi"));
        assert!(!skip_net_iface("eth0"));
    }
}
