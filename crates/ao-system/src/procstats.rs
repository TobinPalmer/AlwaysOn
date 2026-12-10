//! Per-process history (short in-memory ring) and per-app usage baselines (long-running
//! decaying histograms, persisted to the data dir) behind `GET /processes/{pid}/history` and
//! `GET /processes/baselines`.
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::PathBuf;

use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use crate::processes::ProcInfo;
use crate::util::round;

/// How much per-process history is kept in memory.
pub const HISTORY_MS: i64 = 10 * 60 * 1000;
/// Baselines take one sample per app per minute.
const BASELINE_EVERY_MS: i64 = 60 * 1000;
/// Weights decay so samples older than ~this many days stop mattering.
pub const BASELINE_DAYS: u32 = 30;

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
pub struct HistPoint {
    pub ts: i64,
    pub cpu: f64,
    pub mem: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu: Option<f64>,
}

#[derive(Default)]
struct History {
    per_pid: HashMap<u32, VecDeque<HistPoint>>,
    last_ts: Option<i64>,
    interval_ms: i64,
}

static HISTORY: Lazy<Mutex<History>> = Lazy::new(|| Mutex::new(History { interval_ms: 2000, ..Default::default() }));

/// Record one sample of the whole process table (called by the telemetry loop).
pub fn record(ts: i64, list: &[ProcInfo]) {
    let mut h = HISTORY.lock();
    if let Some(prev) = h.last_ts {
        let dt = ts - prev;
        if dt > 0 {
            // Smoothed so a single slow tick doesn't skew the reported cadence.
            h.interval_ms = ((h.interval_ms * 3 + dt) / 4).max(250);
        }
    }
    h.last_ts = Some(ts);
    let cutoff = ts - HISTORY_MS;
    let mut alive = std::collections::HashSet::with_capacity(list.len());
    for p in list {
        alive.insert(p.pid);
        let q = h.per_pid.entry(p.pid).or_default();
        q.push_back(HistPoint { ts, cpu: p.cpu, mem: p.mem, gpu: p.gpu });
        while q.front().map(|x| x.ts < cutoff).unwrap_or(false) {
            q.pop_front();
        }
    }
    h.per_pid.retain(|pid, _| alive.contains(pid));
    drop(h);
    baseline_record(ts, list);
}

/// `(interval_ms, points)` for a pid over the last `window_ms`, or `None` if never seen.
pub fn history(pid: u32, window_ms: i64, now: i64) -> Option<(i64, Vec<HistPoint>)> {
    let h = HISTORY.lock();
    let q = h.per_pid.get(&pid)?;
    let from = now - window_ms.clamp(1000, HISTORY_MS);
    Some((h.interval_ms, q.iter().filter(|p| p.ts >= from).copied().collect()))
}

// ───────────────────────────── baselines ─────────────────────────────

/// Log-spaced histogram buckets: bucket `i` covers `[lo·r^i, lo·r^(i+1))`; values below `lo` go
/// into bucket 0.
#[derive(Debug, Clone, Copy)]
struct Scale {
    lo: f64,
    ratio: f64,
}
const BUCKETS: usize = 48;
/// CPU / GPU percent: 0.02 % … ~100 %.
const PCT: Scale = Scale { lo: 0.02, ratio: 1.195 };
/// Memory bytes: 1 MiB … ~64 GiB.
const MEM: Scale = Scale { lo: 1048576.0, ratio: 1.26 };

impl Scale {
    fn bucket(self, v: f64) -> usize {
        if v <= self.lo {
            return 0;
        }
        (((v / self.lo).ln() / self.ratio.ln()) as usize).min(BUCKETS - 1)
    }
    /// Representative value of a bucket (geometric middle; 0 for the lowest bucket).
    fn value(self, i: usize) -> f64 {
        if i == 0 {
            return 0.0;
        }
        self.lo * self.ratio.powf(i as f64 + 0.5)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AppHist {
    cpu: Vec<f32>,
    mem: Vec<f32>,
    gpu: Vec<f32>,
    /// Total (decayed) weight.
    weight: f64,
    /// Raw sample count (not decayed).
    samples: u64,
    last_ms: i64,
}

impl AppHist {
    fn new() -> Self {
        Self { cpu: vec![0.0; BUCKETS], mem: vec![0.0; BUCKETS], gpu: vec![0.0; BUCKETS], weight: 0.0, samples: 0, last_ms: 0 }
    }
    fn add(&mut self, cpu: f64, mem: f64, gpu: Option<f64>, ts: i64) {
        self.cpu[PCT.bucket(cpu)] += 1.0;
        self.mem[MEM.bucket(mem)] += 1.0;
        if let Some(g) = gpu {
            self.gpu[PCT.bucket(g)] += 1.0;
        }
        self.weight += 1.0;
        self.samples += 1;
        self.last_ms = ts;
    }
    fn decay(&mut self, f: f32) {
        for v in self.cpu.iter_mut().chain(self.mem.iter_mut()).chain(self.gpu.iter_mut()) {
            *v *= f;
        }
        self.weight *= f as f64;
    }
}

fn percentile(h: &[f32], scale: Scale, q: f64) -> Option<f64> {
    let total: f64 = h.iter().map(|v| *v as f64).sum();
    if total <= 0.0 {
        return None;
    }
    let target = total * q;
    let mut acc = 0.0;
    for (i, v) in h.iter().enumerate() {
        acc += *v as f64;
        if acc >= target {
            return Some(scale.value(i));
        }
    }
    Some(scale.value(h.len() - 1))
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Baseline {
    pub cpu_p50: f64,
    pub cpu_p95: f64,
    pub mem_p50: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_p50: Option<f64>,
    pub samples: u64,
}

impl AppHist {
    pub fn baseline(&self) -> Option<Baseline> {
        Some(Baseline {
            cpu_p50: round(percentile(&self.cpu, PCT, 0.5)?, 2),
            cpu_p95: round(percentile(&self.cpu, PCT, 0.95)?, 2),
            mem_p50: percentile(&self.mem, MEM, 0.5)? as u64,
            gpu_p50: percentile(&self.gpu, PCT, 0.5).map(|v| round(v, 1)),
            samples: self.samples,
        })
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Baselines {
    apps: BTreeMap<String, AppHist>,
    last_ms: i64,
    last_decay_ms: i64,
    #[serde(skip)]
    path: Option<PathBuf>,
    #[serde(skip)]
    dirty: u32,
}

static BASELINES: Lazy<Mutex<Baselines>> = Lazy::new(|| Mutex::new(Baselines::default()));

/// Load persisted baselines (call once at startup).
pub fn load_baselines(path: PathBuf) {
    let mut b: Baselines = std::fs::read(&path).ok().and_then(|d| serde_json::from_slice(&d).ok()).unwrap_or_default();
    b.path = Some(path);
    *BASELINES.lock() = b;
}

fn save(b: &Baselines) {
    if let (Some(p), Ok(d)) = (&b.path, serde_json::to_vec(b)) {
        let tmp = p.with_extension("tmp");
        if std::fs::write(&tmp, d).is_ok() {
            let _ = std::fs::rename(&tmp, p);
        }
    }
}

/// Sum per app (lower-case process name), the same grouping as `?group=true`.
fn per_app(list: &[ProcInfo]) -> HashMap<String, (f64, f64, Option<f64>)> {
    let mut m: HashMap<String, (f64, f64, Option<f64>)> = HashMap::new();
    for p in list {
        let e = m.entry(p.name.to_ascii_lowercase()).or_insert((0.0, 0.0, None));
        e.0 += p.cpu;
        e.1 += p.mem as f64;
        if let Some(g) = p.gpu {
            e.2 = Some(e.2.unwrap_or(0.0) + g);
        }
    }
    m
}

fn baseline_record(ts: i64, list: &[ProcInfo]) {
    let mut b = BASELINES.lock();
    if ts - b.last_ms < BASELINE_EVERY_MS {
        return;
    }
    b.last_ms = ts;
    // Daily decay: weight halves roughly every BASELINE_DAYS / 2 days.
    if b.last_decay_ms == 0 {
        b.last_decay_ms = ts;
    } else if ts - b.last_decay_ms >= 86_400_000 {
        b.last_decay_ms = ts;
        let f = 1.0 - 1.0 / BASELINE_DAYS as f32;
        for h in b.apps.values_mut() {
            h.decay(f);
        }
        // Forget apps not seen for a whole window.
        let cutoff = ts - BASELINE_DAYS as i64 * 86_400_000;
        b.apps.retain(|_, h| h.last_ms >= cutoff);
    }
    for (name, (cpu, mem, gpu)) in per_app(list) {
        b.apps.entry(name).or_insert_with(AppHist::new).add(cpu, mem, gpu, ts);
    }
    b.dirty += 1;
    if b.dirty >= 10 {
        b.dirty = 0;
        save(&b);
    }
}

/// Baselines for apps with at least `min_samples` minutes of data.
pub fn baselines(min_samples: u64) -> BTreeMap<String, Baseline> {
    let b = BASELINES.lock();
    b.apps.iter().filter(|(_, h)| h.samples >= min_samples).filter_map(|(k, h)| Some((k.clone(), h.baseline()?))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scale_roundtrip() {
        for v in [0.1, 1.0, 5.0, 37.0, 99.0] {
            let b = PCT.bucket(v);
            let back = PCT.value(b);
            assert!((back / v - 1.0).abs() < 0.2, "{v} -> {back}");
        }
        assert_eq!(PCT.bucket(0.0), 0);
        assert_eq!(PCT.bucket(1e9), BUCKETS - 1);
        let gb = 2.0 * 1024.0 * 1024.0 * 1024.0;
        assert!((MEM.value(MEM.bucket(gb)) / gb - 1.0).abs() < 0.2);
    }

    #[test]
    fn percentiles_from_hist() {
        let mut h = AppHist::new();
        for i in 0..100 {
            h.add(if i < 90 { 1.0 } else { 20.0 }, 300e6, Some(0.0), i);
        }
        let b = h.baseline().unwrap();
        assert!((b.cpu_p50 - 1.0).abs() < 0.2, "{b:?}");
        assert!(b.cpu_p95 > 15.0 && b.cpu_p95 < 25.0, "{b:?}");
        assert!((b.mem_p50 as f64 / 300e6 - 1.0).abs() < 0.2);
        assert_eq!(b.gpu_p50, Some(0.0));
        assert_eq!(b.samples, 100);
        h.decay(0.5);
        assert_eq!(h.baseline().unwrap().cpu_p50, b.cpu_p50);
    }
}
