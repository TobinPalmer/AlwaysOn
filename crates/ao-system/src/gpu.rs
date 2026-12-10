//! NVIDIA GPU telemetry: NVML (dynamically loaded `nvml.dll` / `libnvidia-ml.so.1`), falling back to
//! parsing `nvidia-smi --query-gpu` CSV.
use std::time::{Duration, Instant};

use nvml_wrapper::enum_wrappers::device::{Clock, TemperatureSensor};
use nvml_wrapper::Nvml;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::Serialize;

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct GpuInfo {
    pub index: u32,
    pub name: String,
    /// 0-100 %.
    pub usage: Option<f64>,
    /// Bytes.
    pub mem_used: Option<u64>,
    pub mem_total: Option<u64>,
    pub temp_c: Option<f64>,
    pub power_w: Option<f64>,
    pub power_limit_w: Option<f64>,
    pub fan_pct: Option<f64>,
    pub clock_mhz: Option<u32>,
    pub mem_clock_mhz: Option<u32>,
    /// NVENC / NVDEC load % (NVML only).
    pub encoder_pct: Option<f64>,
    pub decoder_pct: Option<f64>,
    pub source: &'static str,
}

enum Backend {
    Nvml(Nvml),
    Smi(String),
    None,
}

struct State {
    backend: Option<Backend>,
    /// Re-probe periodically when nothing was found (driver installed / dGPU re-enabled later).
    probed_at: Instant,
    smi_failures: u32,
}

static STATE: Lazy<Mutex<State>> =
    Lazy::new(|| Mutex::new(State { backend: None, probed_at: Instant::now(), smi_failures: 0 }));

const SMI_FIELDS: &str =
    "index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit,fan.speed,clocks.gr,clocks.mem";

fn smi_path() -> Option<String> {
    let candidates: &[&str] = if cfg!(windows) {
        &["nvidia-smi.exe", r"C:\Windows\System32\nvidia-smi.exe"]
    } else {
        &["nvidia-smi", "/usr/lib/wsl/lib/nvidia-smi", "/usr/bin/nvidia-smi"]
    };
    candidates
        .iter()
        .find(|c| if c.contains(['/', '\\']) { std::path::Path::new(c).exists() } else { ao_core::cmd::which(c.trim_end_matches(".exe")) })
        .map(|s| s.to_string())
}

fn probe() -> Backend {
    match Nvml::init() {
        Ok(n) if n.device_count().map(|c| c > 0).unwrap_or(false) => return Backend::Nvml(n),
        Ok(_) => {}
        Err(e) => tracing::debug!("NVML unavailable: {e}"),
    }
    if let Some(p) = smi_path() {
        if run_smi(&p).map(|v| !v.is_empty()).unwrap_or(false) {
            return Backend::Smi(p);
        }
    }
    Backend::None
}

/// Run a blocking command with a timeout (nvidia-smi can stall while the dGPU wakes up).
fn output_with_timeout(mut cmd: std::process::Command, timeout: Duration) -> Option<String> {
    use std::io::Read;
    let mut child = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stdout.read_to_string(&mut s);
        s
    });
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(st)) => {
                let out = reader.join().ok()?;
                return st.success().then_some(out);
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn run_smi(path: &str) -> Option<Vec<GpuInfo>> {
    let mut c = ao_core::cmd::std_command(path);
    c.args([&format!("--query-gpu={SMI_FIELDS}"), "--format=csv,noheader,nounits"]);
    let out = output_with_timeout(c, Duration::from_secs(6))?;
    Some(parse_smi_csv(&out))
}

fn smi_num(s: &str) -> Option<f64> {
    let s = s.trim();
    if s.is_empty() || s.starts_with('[') || s.eq_ignore_ascii_case("N/A") {
        return None;
    }
    s.trim_end_matches(|c: char| c.is_alphabetic() || c == '%' || c == ' ').trim().parse().ok()
}

/// Parse `nvidia-smi --query-gpu=<SMI_FIELDS> --format=csv,noheader,nounits`.
pub fn parse_smi_csv(text: &str) -> Vec<GpuInfo> {
    let mut v = Vec::new();
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let f: Vec<&str> = line.split(',').map(str::trim).collect();
        if f.len() < 11 {
            continue;
        }
        let Some(index) = f[0].parse::<u32>().ok() else { continue };
        const MIB: f64 = 1024.0 * 1024.0;
        v.push(GpuInfo {
            index,
            name: f[1].to_string(),
            usage: smi_num(f[2]),
            mem_used: smi_num(f[3]).map(|m| (m * MIB) as u64),
            mem_total: smi_num(f[4]).map(|m| (m * MIB) as u64),
            temp_c: smi_num(f[5]),
            power_w: smi_num(f[6]),
            power_limit_w: smi_num(f[7]),
            fan_pct: smi_num(f[8]),
            clock_mhz: smi_num(f[9]).map(|x| x as u32),
            mem_clock_mhz: smi_num(f[10]).map(|x| x as u32),
            encoder_pct: None,
            decoder_pct: None,
            source: "nvidia-smi",
        });
    }
    v
}

fn read_nvml(n: &Nvml) -> Option<Vec<GpuInfo>> {
    let count = n.device_count().ok()?;
    let mut v = Vec::new();
    for i in 0..count {
        let Ok(d) = n.device_by_index(i) else { continue };
        let mem = d.memory_info().ok();
        let fan = d.num_fans().ok().filter(|c| *c > 0).and_then(|_| d.fan_speed(0).ok());
        v.push(GpuInfo {
            index: i,
            name: d.name().unwrap_or_else(|_| "NVIDIA GPU".into()),
            usage: d.utilization_rates().ok().map(|u| u.gpu as f64),
            mem_used: mem.as_ref().map(|m| m.used),
            mem_total: mem.as_ref().map(|m| m.total),
            temp_c: d.temperature(TemperatureSensor::Gpu).ok().map(|t| t as f64),
            power_w: d.power_usage().ok().map(|mw| crate::util::round(mw as f64 / 1000.0, 1)),
            power_limit_w: d
                .enforced_power_limit()
                .or_else(|_| d.power_management_limit())
                .ok()
                .map(|mw| crate::util::round(mw as f64 / 1000.0, 1)),
            fan_pct: fan.map(|f| f as f64),
            clock_mhz: d.clock_info(Clock::Graphics).ok(),
            mem_clock_mhz: d.clock_info(Clock::Memory).ok(),
            encoder_pct: d.encoder_utilization().ok().map(|u| u.utilization as f64),
            decoder_pct: d.decoder_utilization().ok().map(|u| u.utilization as f64),
            source: "nvml",
        });
    }
    Some(v)
}

/// Current readings for every NVIDIA GPU (blocking; call from `spawn_blocking`).
pub fn read() -> Vec<GpuInfo> {
    let mut st = STATE.lock();
    let reprobe = match &st.backend {
        None => true,
        Some(Backend::None) => st.probed_at.elapsed() > Duration::from_secs(300),
        _ => false,
    };
    if reprobe {
        st.backend = Some(probe());
        st.probed_at = Instant::now();
    }
    match st.backend.as_ref() {
        Some(Backend::Nvml(n)) => match read_nvml(n) {
            Some(v) => v,
            None => {
                st.backend = None;
                vec![]
            }
        },
        Some(Backend::Smi(p)) => match run_smi(p) {
            Some(v) => {
                st.smi_failures = 0;
                v
            }
            None => {
                st.smi_failures += 1;
                if st.smi_failures > 5 {
                    st.backend = None;
                    st.smi_failures = 0;
                }
                vec![]
            }
        },
        _ => vec![],
    }
}

/// PIDs currently using the GPU (graphics + compute). Used to guard switching to Eco mode.
pub fn gpu_pids() -> Vec<u32> {
    let st = STATE.lock();
    let Some(Backend::Nvml(n)) = st.backend.as_ref() else { return vec![] };
    let mut pids = Vec::new();
    if let Ok(count) = n.device_count() {
        for i in 0..count {
            if let Ok(d) = n.device_by_index(i) {
                for p in d.running_graphics_processes().unwrap_or_default().into_iter().chain(d.running_compute_processes().unwrap_or_default()) {
                    if !pids.contains(&p.pid) {
                        pids.push(p.pid);
                    }
                }
            }
        }
    }
    pids
}

/// Dedicated GPU memory per pid (bytes) where NVML reports it (Linux / TCC; Windows WDDM
/// usually doesn't, so this is often empty there). Only queries an already-probed NVML backend.
pub fn proc_vram() -> std::collections::HashMap<u32, u64> {
    use nvml_wrapper::enums::device::UsedGpuMemory;
    let mut m = std::collections::HashMap::new();
    let st = STATE.lock();
    let Some(Backend::Nvml(n)) = st.backend.as_ref() else { return m };
    for i in 0..n.device_count().unwrap_or(0) {
        let Ok(d) = n.device_by_index(i) else { continue };
        for p in d.running_graphics_processes().unwrap_or_default().into_iter().chain(d.running_compute_processes().unwrap_or_default()) {
            if let UsedGpuMemory::Used(b) = p.used_gpu_memory {
                *m.entry(p.pid).or_insert(0) += b;
            }
        }
    }
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nvidia_smi_csv() {
        let csv = "0, NVIDIA GeForce RTX 4060 Laptop GPU, 37, 1234, 8188, 61, 23.45, 80.00, [N/A], 2100, 8001\n";
        let g = parse_smi_csv(csv);
        assert_eq!(g.len(), 1);
        let g = &g[0];
        assert_eq!(g.index, 0);
        assert_eq!(g.name, "NVIDIA GeForce RTX 4060 Laptop GPU");
        assert_eq!(g.usage, Some(37.0));
        assert_eq!(g.mem_used, Some(1234 * 1024 * 1024));
        assert_eq!(g.mem_total, Some(8188 * 1024 * 1024));
        assert_eq!(g.temp_c, Some(61.0));
        assert_eq!(g.power_w, Some(23.45));
        assert_eq!(g.power_limit_w, Some(80.0));
        assert_eq!(g.fan_pct, None);
        assert_eq!(g.clock_mhz, Some(2100));
        assert_eq!(g.mem_clock_mhz, Some(8001));
    }

    #[test]
    fn parses_unsupported_fields_and_multiple_gpus() {
        let csv = "0, GPU A, [Not Supported], 0, 4096, 40, [Not Supported], [Not Supported], 30, 300, 405\n\
                   1, GPU B, 5, 10, 2048, 35, 5.1, 35.0, N/A, 210, 405\n\
                   garbage line\n";
        let g = parse_smi_csv(csv);
        assert_eq!(g.len(), 2);
        assert_eq!(g[0].usage, None);
        assert_eq!(g[0].power_w, None);
        assert_eq!(g[0].fan_pct, Some(30.0));
        assert_eq!(g[1].index, 1);
        assert_eq!(g[1].fan_pct, None);
        assert_eq!(g[1].power_limit_w, Some(35.0));
    }
}
