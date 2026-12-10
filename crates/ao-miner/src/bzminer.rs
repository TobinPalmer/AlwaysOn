//! BzMiner HTTP API (v100.x) parsing, launch arguments and a tiny localhost client.
//!
//! * `GET /api/mining`   → `{"available":bool,"state":"mining|paused|stopped"}`
//! * `POST /api/mining`  ← `{"action":"start|pause|stop"}`
//! * `GET /api/snapshot` → `{summary:{…}, devices:[…], pools:[…]}` (values may be null / strings)
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

use crate::coins::{CoinDef, Device};
use crate::config::CoinConfig;

// ---------- lenient JSON helpers ----------

pub fn num(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) => s.trim().trim_end_matches('%').trim().parse::<f64>().ok().filter(|f| f.is_finite()),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    }
}

pub fn int(v: Option<&Value>) -> Option<u64> {
    num(v).filter(|f| *f >= 0.0).map(|f| f as u64)
}

pub fn text(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(s) => Some(s.trim().to_string()).filter(|s| !s.is_empty()),
        Value::Array(a) => a.iter().find_map(|x| text(Some(x))),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

pub fn boolean(v: Option<&Value>) -> Option<bool> {
    match v? {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => n.as_f64().map(|f| f != 0.0),
        Value::String(s) => match s.to_ascii_lowercase().as_str() {
            "true" | "yes" | "1" | "connected" => Some(true),
            "false" | "no" | "0" | "disconnected" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

// ---------- parsed types ----------

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct MiningState {
    pub available: bool,
    /// `mining` | `paused` | `stopped`
    pub state: String,
}

pub fn parse_mining(v: &Value) -> Option<MiningState> {
    let state = text(v.get("state"))?.to_ascii_lowercase();
    Some(MiningState { available: boolean(v.get("available")).unwrap_or(true), state })
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct DeviceInfo {
    pub index: i64,
    pub name: String,
    pub backend: String,
    pub hashrate: Option<f64>,
    pub accepted: u64,
    pub rejected: u64,
    pub temp_c: Option<f64>,
    pub hotspot_c: Option<f64>,
    /// Memory junction temperature, when BzMiner reports one.
    pub mem_temp_c: Option<f64>,
    pub power_w: Option<f64>,
    pub fan_pct: Option<f64>,
    pub core_mhz: Option<f64>,
    pub mem_mhz: Option<f64>,
    pub util_pct: Option<f64>,
    pub mining: bool,
    pub status: String,
    pub algorithm: String,
}

impl DeviceInfo {
    pub fn is_gpu(&self) -> bool {
        matches!(self.backend.as_str(), "cuda" | "opencl" | "hip" | "rocm" | "nvidia" | "amd" | "intel" | "gpu")
    }
    pub fn is_cpu(&self) -> bool {
        self.backend == "cpu"
    }
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct PoolInfo {
    pub url: String,
    pub algorithm: String,
    pub connected: Option<bool>,
    pub hashrate: Option<f64>,
    pub pool_hashrate: Option<f64>,
    pub accepted: u64,
    pub rejected: u64,
    pub stale: u64,
    pub latency_ms: Option<f64>,
    pub difficulty: Option<f64>,
    pub worker: String,
    pub status: String,
    pub uptime_s: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Snapshot {
    pub total_hashrate: Option<f64>,
    pub accepted: u64,
    pub rejected: u64,
    pub stale: u64,
    pub uptime_s: Option<u64>,
    pub power_w: Option<f64>,
    pub devices: Vec<DeviceInfo>,
    pub pools: Vec<PoolInfo>,
}

pub fn parse_snapshot(v: &Value) -> Option<Snapshot> {
    let obj = v.as_object()?;
    if !obj.contains_key("devices") && !obj.contains_key("summary") {
        return None;
    }
    let s = v.get("summary").cloned().unwrap_or(Value::Null);
    let devices = v
        .get("devices")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter(|d| d.is_object())
                .map(|d| DeviceInfo {
                    index: num(d.get("index")).unwrap_or(-1.0) as i64,
                    name: text(d.get("name")).unwrap_or_default(),
                    backend: text(d.get("backend")).unwrap_or_default().to_ascii_lowercase(),
                    hashrate: num(d.get("hashrate")),
                    accepted: int(d.get("accepted")).unwrap_or(0),
                    rejected: int(d.get("rejected")).unwrap_or(0),
                    temp_c: num(d.get("temp_c")).filter(|t| *t > 0.0),
                    hotspot_c: num(d.get("hotspot_c")).filter(|t| *t > 0.0),
                    mem_temp_c: ["mem_temp_c", "memory_temp_c", "vram_temp_c", "mem_junction_c"]
                        .iter()
                        .find_map(|k| num(d.get(*k)))
                        .filter(|t| *t > 0.0),
                    power_w: num(d.get("power_w")),
                    fan_pct: num(d.get("fan_pct")),
                    core_mhz: num(d.get("core_mhz")),
                    mem_mhz: num(d.get("mem_mhz")),
                    util_pct: num(d.get("util_pct")),
                    mining: boolean(d.get("mining")).unwrap_or(false),
                    status: text(d.get("status")).unwrap_or_default(),
                    algorithm: text(d.get("algorithm")).unwrap_or_default().to_ascii_lowercase(),
                })
                .collect()
        })
        .unwrap_or_default();
    let pools = v
        .get("pools")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter(|p| p.is_object())
                .map(|p| PoolInfo {
                    url: text(p.get("url")).unwrap_or_default(),
                    algorithm: text(p.get("algorithm")).unwrap_or_default().to_ascii_lowercase(),
                    connected: boolean(p.get("connected")),
                    hashrate: num(p.get("hashrate")),
                    pool_hashrate: num(p.get("pool_hashrate")),
                    accepted: int(p.get("accepted")).unwrap_or(0),
                    rejected: int(p.get("rejected")).unwrap_or(0),
                    stale: int(p.get("stale")).unwrap_or(0),
                    latency_ms: num(p.get("latency_ms")),
                    difficulty: num(p.get("difficulty")),
                    worker: text(p.get("worker")).unwrap_or_default(),
                    status: text(p.get("status")).unwrap_or_default(),
                    uptime_s: int(p.get("uptime_s")),
                })
                .collect()
        })
        .unwrap_or_default();
    Some(Snapshot {
        total_hashrate: num(s.get("total_hashrate")),
        accepted: int(s.get("accepted")).unwrap_or(0),
        rejected: int(s.get("rejected")).unwrap_or(0),
        stale: int(s.get("stale")).unwrap_or(0),
        uptime_s: int(s.get("uptime_s")),
        power_w: num(s.get("power_w")),
        devices,
        pools,
    })
}

/// One coin's reading, reduced the way the Python `miner_sample` did: pools filtered by algorithm,
/// `connected` = any, hashrate = max over connected pools (else all), share counts summed.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Sample {
    pub connected: Option<bool>,
    pub hashrate: Option<f64>,
    pub accepted: u64,
    pub rejected: u64,
    pub stale: u64,
    pub latency_ms: Option<f64>,
    pub pool_url: Option<String>,
    pub uptime_s: Option<u64>,
    /// Power of the devices doing the mining (W).
    pub power_w: Option<f64>,
    /// Hottest mining device temperature.
    pub temp_c: Option<f64>,
    pub fan_pct: Option<f64>,
    pub gpu: Option<DeviceInfo>,
    pub cpu: Option<DeviceInfo>,
}

pub fn sample(snap: &Snapshot, def: &CoinDef) -> Sample {
    let algo = def.algo;
    let pools: Vec<&PoolInfo> = {
        let m: Vec<&PoolInfo> = snap.pools.iter().filter(|p| p.algorithm.is_empty() || p.algorithm == algo).collect();
        m
    };
    let connected_pools: Vec<&PoolInfo> = pools.iter().copied().filter(|p| p.connected == Some(true)).collect();
    let connected = if pools.is_empty() { None } else { Some(!connected_pools.is_empty()) };
    let rate_src = if connected_pools.is_empty() { &pools } else { &connected_pools };
    let mut hashrate = rate_src.iter().filter_map(|p| p.hashrate).fold(None, |a: Option<f64>, h| Some(a.map_or(h, |a| a.max(h))));
    let mining_devs: Vec<&DeviceInfo> = snap
        .devices
        .iter()
        .filter(|d| d.mining && (d.algorithm.is_empty() || d.algorithm == algo))
        .filter(|d| match def.device {
            Device::Gpu => d.is_gpu(),
            Device::Cpu => d.is_cpu(),
        })
        .collect();
    if hashrate.is_none() {
        hashrate = snap.total_hashrate.or_else(|| {
            let s: f64 = mining_devs.iter().filter_map(|d| d.hashrate).sum();
            (!mining_devs.is_empty()).then_some(s)
        });
    }
    let (accepted, rejected, stale) = if pools.is_empty() {
        (snap.accepted, snap.rejected, snap.stale)
    } else {
        (pools.iter().map(|p| p.accepted).sum(), pools.iter().map(|p| p.rejected).sum(), pools.iter().map(|p| p.stale).sum())
    };
    let power: Vec<f64> = mining_devs.iter().filter_map(|d| d.power_w).collect();
    let power_w = if power.is_empty() { None } else { Some(power.iter().sum()) };
    let temp_c = mining_devs.iter().filter_map(|d| d.temp_c).fold(None, |a: Option<f64>, t| Some(a.map_or(t, |a| a.max(t))));
    let fan_pct = mining_devs.iter().filter_map(|d| d.fan_pct).fold(None, |a: Option<f64>, t| Some(a.map_or(t, |a| a.max(t))));
    let best_pool = connected_pools.first().or(pools.first());
    Sample {
        connected,
        hashrate,
        accepted,
        rejected,
        stale,
        latency_ms: best_pool.and_then(|p| p.latency_ms),
        pool_url: best_pool.map(|p| p.url.clone()).filter(|u| !u.is_empty()),
        uptime_s: snap.uptime_s,
        power_w,
        temp_c,
        fan_pct,
        gpu: snap.devices.iter().find(|d| d.is_gpu()).cloned(),
        cpu: snap.devices.iter().find(|d| d.is_cpu()).cloned(),
    }
}

/// `bzminer --list-algos` → `{algo: dev_fee_fraction}`.
pub fn parse_algos(v: &Value) -> Vec<(String, f64)> {
    v.get("algorithms")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|x| Some((text(x.get("name"))?.to_ascii_lowercase(), num(x.get("dev_fee"))? / 100.0)))
                .collect()
        })
        .unwrap_or_default()
}

/// Extract the JSON object from noisy stdout (BzMiner may print banner lines first).
pub fn extract_json(s: &str) -> Option<Value> {
    let start = s.find('{')?;
    let end = s.rfind('}')?;
    serde_json::from_str(s.get(start..=end)?).ok()
}

// ---------- launch arguments ----------

pub fn randomx_threads(logical: usize, physical: usize, reserve: u32) -> u32 {
    let logical = logical.max(1);
    let physical = if physical == 0 { logical } else { physical };
    let avail = logical.saturating_sub(reserve as usize).max(1);
    physical.min(avail).min(8).max(1) as u32
}

/// BzMiner arguments for one coin (same flags as the Python `miner_command`).
pub fn launch_args(def: &CoinDef, c: &CoinConfig, cpu_threads: u32) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "-a", def.algo, "-o", "log", "--log-table-interval", "10000", "--auto-update", "off", "--no-watchdog", "--stall-guard",
        "off", "--oc-card-defaults", "0", "--logfile", "/dev/null",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    for (k, v) in [("http_enabled", "true".to_string()), ("http_address", "127.0.0.1".into()), ("http_port", c.api_port.to_string())] {
        a.push("--set".into());
        a.push(format!("{k}={v}"));
    }
    a.extend(["--amd", "0", "--intel", "0"].map(String::from));
    a.extend(["-p".into(), c.pool.clone(), "-w".into(), c.wallet.clone(), "--worker".into(), c.worker.clone()]);
    if c.pool.starts_with("stratum+ssl://") {
        a.push("--ssl-verify".into());
    }
    match def.device {
        Device::Cpu => {
            a.extend(["--nvidia", "0", "--cpu", "1", "--cpu_threads"].map(String::from));
            a.push(cpu_threads.max(1).to_string());
            a.push("--disable_huge_pages".into());
        }
        Device::Gpu => {
            a.extend(["--nvidia", "1", "--cpu", "0"].map(String::from));
            if c.gpu_intensity > 0 {
                a.push("--intensity".into());
                a.push(c.gpu_intensity.to_string());
            }
        }
    }
    a.extend(c.extra_args.iter().cloned());
    a
}

// ---------- client ----------

#[derive(Clone)]
pub struct Client {
    http: reqwest::Client,
    host: String,
}

impl Client {
    pub fn new(host: &str) -> Self {
        let http = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_millis(2000))
            .connect_timeout(Duration::from_millis(800))
            .build()
            .unwrap_or_default();
        Self { http, host: host.to_string() }
    }

    fn url(&self, port: u16, path: &str) -> String {
        format!("http://{}:{port}{path}", self.host)
    }

    pub async fn snapshot(&self, port: u16) -> Option<Snapshot> {
        let v: Value = self.http.get(self.url(port, "/api/snapshot")).send().await.ok()?.json().await.ok()?;
        parse_snapshot(&v)
    }

    pub async fn mining(&self, port: u16) -> Option<MiningState> {
        let v: Value = self.http.get(self.url(port, "/api/mining")).send().await.ok()?.json().await.ok()?;
        parse_mining(&v)
    }

    /// `start` | `pause` | `stop`.
    pub async fn action(&self, port: u16, action: &str) -> bool {
        self.http
            .post(self.url(port, "/api/mining"))
            .json(&serde_json::json!({ "action": action }))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coins::coin;
    use serde_json::json;

    const MONITOR: &str = include_str!("../tests/fixtures/bzminer_snapshot_monitor.json");
    const ALGOS: &str = include_str!("../tests/fixtures/bzminer_list_algos.json");

    #[test]
    fn parses_captured_monitor_snapshot() {
        let v: Value = serde_json::from_str(MONITOR).unwrap();
        let s = parse_snapshot(&v).unwrap();
        assert_eq!(s.devices.len(), 2);
        assert!(s.devices[0].is_cpu());
        assert_eq!(s.devices[0].temp_c, None); // null
        let g = &s.devices[1];
        assert!(g.is_gpu());
        assert_eq!(g.temp_c, Some(68.0));
        assert_eq!(g.power_w, Some(20.3));
        assert!(!g.mining);
        assert_eq!(s.uptime_s, Some(5));
        let smp = sample(&s, coin("prl").unwrap());
        assert_eq!(smp.connected, None);
        assert_eq!(smp.hashrate, Some(0.0));
        assert_eq!(smp.power_w, None);
        assert_eq!(smp.gpu.unwrap().temp_c, Some(68.0));
    }

    #[test]
    fn parses_mining_state() {
        let m = parse_mining(&json!({"available":false,"state":"stopped"})).unwrap();
        assert!(!m.available);
        assert_eq!(m.state, "stopped");
        assert_eq!(parse_mining(&json!({"state":"Mining"})).unwrap().state, "mining");
        assert!(parse_mining(&json!({})).is_none());
    }

    #[test]
    fn sample_reduces_pools_like_python() {
        let v = json!({
            "summary": {"total_hashrate": "1.5e14", "accepted": 9, "uptime_s": 120, "power_w": 95.1},
            "devices": [
                {"index":1,"backend":"cuda","mining":true,"algorithm":"pearl","temp_c":"78","power_w":94.7,"fan_pct":null,"hashrate":1.05e14},
                {"index":0,"backend":"cpu","mining":false,"temp_c":null}
            ],
            "pools": [
                {"url":["stratum+tcp://us.pearl.herominers.com:1200"],"algorithm":"pearl","connected":true,"hashrate":1.05e14,"accepted":200,"rejected":1,"stale":2,"latency_ms":31},
                {"url":["stratum+tcp://backup:1200"],"algorithm":"pearl","connected":false,"hashrate":2e14,"accepted":35,"rejected":0,"stale":0},
                {"url":["stratum+tcp://other:1"],"algorithm":"ergo","connected":true,"hashrate":9e9,"accepted":1000}
            ]
        });
        let s = parse_snapshot(&v).unwrap();
        let smp = sample(&s, coin("prl").unwrap());
        assert_eq!(smp.connected, Some(true));
        assert_eq!(smp.hashrate, Some(1.05e14)); // max over connected only
        assert_eq!((smp.accepted, smp.rejected, smp.stale), (235, 1, 2));
        assert_eq!(smp.pool_url.as_deref(), Some("stratum+tcp://us.pearl.herominers.com:1200"));
        assert_eq!(smp.latency_ms, Some(31.0));
        assert_eq!(smp.temp_c, Some(78.0));
        assert_eq!(smp.power_w, Some(94.7));

        // all pools disconnected → hashrate from all, connected=false
        let v2 = json!({"devices":[],"pools":[{"algorithm":"pearl","connected":false,"hashrate":5.0}]});
        let smp2 = sample(&parse_snapshot(&v2).unwrap(), coin("prl").unwrap());
        assert_eq!(smp2.connected, Some(false));
        assert_eq!(smp2.hashrate, Some(5.0));
    }

    #[test]
    fn parses_dev_fees() {
        let fees = parse_algos(&extract_json(&format!("banner line\n{ALGOS}\n")).unwrap());
        let get = |n: &str| fees.iter().find(|(a, _)| a == n).map(|x| x.1);
        assert_eq!(get("pearl"), Some(0.02));
        assert_eq!(get("ergo"), Some(0.01));
        assert_eq!(get("randomx"), Some(0.01));
    }

    #[test]
    fn launch_args_match_python() {
        let prl = coin("prl").unwrap();
        let mut c = crate::config::CoinConfig::defaults_for(prl);
        c.wallet = "WALLET".into();
        c.gpu_intensity = 20;
        let a = launch_args(prl, &c, 0);
        let s = a.join(" ");
        assert!(s.starts_with("-a pearl -o log"));
        assert!(s.contains("--set http_port=4014"));
        assert!(s.contains("-p stratum+tcp://us.pearl.herominers.com:1200 -w WALLET --worker g14"));
        assert!(s.contains("--nvidia 1 --cpu 0 --intensity 20"));
        assert!(!s.contains("--ssl-verify"));

        let xmr = coin("xmr").unwrap();
        let mut x = crate::config::CoinConfig::defaults_for(xmr);
        x.pool = "stratum+ssl://us.monero.herominers.com:1111".into();
        let s = launch_args(xmr, &x, 8).join(" ");
        assert!(s.contains("--ssl-verify"));
        assert!(s.contains("--nvidia 0 --cpu 1 --cpu_threads 8 --disable_huge_pages"));
        assert_eq!(randomx_threads(24, 12, 4), 8);
        assert_eq!(randomx_threads(8, 4, 4), 4);
        assert_eq!(randomx_threads(2, 0, 4), 1);
    }
}
