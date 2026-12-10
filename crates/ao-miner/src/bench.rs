//! Agent-side GPU benchmark (Optimize page): sweeps GPU intensity and `gpu_oc` (power limit /
//! core clock lock) on a running GPU coin, measures hashrate/power/temperature for each step and
//! restores the original settings at the end. The last finished job (with the driver version it
//! ran on) is kept in `<data>/miner/bench-last.json`.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use ao_core::{now_ms, ApiError, ApiResult};

use crate::coins::{self, Device};
use crate::config::GpuOc;
use crate::supervisor::Miner;

const MAX_STEPS: usize = 12;
const APPLY_MAX_MS: i64 = 120_000;
const SETTLE_MS: i64 = 30_000;
const MEASURE_MS: i64 = 60_000;
const SAMPLE_MS: u64 = 3_000;

static JOB: Mutex<Option<Job>> = Mutex::new(None);
static CANCEL: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
pub struct Tune {
    pub gpu_intensity: u32,
    pub power_limit_w: Option<f64>,
    pub core_lock_mhz: Option<f64>,
    pub mem_offset_mhz: Option<f64>,
}

impl Tune {
    fn oc(&self) -> GpuOc {
        // The memory offset can't be applied (see gpu.rs); never pass it on.
        GpuOc { power_limit_w: self.power_limit_w, core_lock_mhz: self.core_lock_mhz, mem_offset_mhz: None }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchPoint {
    #[serde(flatten)]
    pub tune: Tune,
    pub intensity: u32,
    pub hashrate: f64,
    pub temp_c: Option<f64>,
    pub power_w: Option<f64>,
    pub fan_pct: Option<f64>,
    pub hotspot_c: Option<f64>,
    pub throttled: bool,
    pub samples: u32,
    /// What couldn't be applied for this step (e.g. the memory offset, a refused power limit).
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub state: String,
    pub coin: String,
    pub unit: String,
    pub goal: Option<String>,
    pub steps: Vec<Tune>,
    pub idx: i64,
    pub stage: String,
    pub stage_started_ms: i64,
    pub stage_ends_ms: i64,
    pub started_ms: i64,
    pub finished_ms: Option<i64>,
    pub baseline: Tune,
    pub perf_mode: Option<String>,
    pub power_limit_w: Option<f64>,
    pub driver_version: Option<String>,
    pub points: Vec<BenchPoint>,
    pub error: Option<String>,
}

/// A benchmark step from client JSON (same normalisation as the web mock): intensity 0–32
/// (0 = BzMiner default), power limit ≥ the default limit = no cap, clamped to 60–175 W.
pub fn tune_of(v: &Value, default_pl: Option<f64>) -> Tune {
    let num = |k: &str| v.get(k).and_then(Value::as_f64).filter(|x| x.is_finite() && *x != 0.0);
    let pl = num("power_limit_w").filter(|w| default_pl.is_none_or(|d| *w < d)).map(|w| w.round().clamp(60.0, 175.0));
    Tune {
        gpu_intensity: num("gpu_intensity").map(|i| i.round().clamp(0.0, 32.0) as u32).unwrap_or(0),
        power_limit_w: pl,
        core_lock_mhz: num("core_lock_mhz").map(|m| m.round().clamp(1000.0, 2700.0)),
        mem_offset_mhz: num("mem_offset_mhz").map(|m| m.round().clamp(-1000.0, 2000.0)),
    }
}

pub fn default_sweep(default_pl: Option<f64>) -> Vec<Tune> {
    [
        json!({}),
        json!({"mem_offset_mhz": 1000}),
        json!({"power_limit_w": 105, "mem_offset_mhz": 1000}),
        json!({"power_limit_w": 95, "core_lock_mhz": 1950, "mem_offset_mhz": 1000}),
        json!({"power_limit_w": 85, "core_lock_mhz": 1800, "mem_offset_mhz": 1000}),
        json!({"power_limit_w": 75, "core_lock_mhz": 1650, "mem_offset_mhz": 1000}),
        json!({"gpu_intensity": 18, "power_limit_w": 70, "core_lock_mhz": 1500, "mem_offset_mhz": 1000}),
    ]
    .iter()
    .map(|v| tune_of(v, default_pl))
    .collect()
}

/// Steps to run: the client's sweep (max 12) or the default one, plus the baseline if missing.
pub fn plan(sweep: Option<&Vec<Value>>, baseline: Tune, default_pl: Option<f64>) -> Vec<Tune> {
    let mut steps: Vec<Tune> = match sweep.filter(|s| !s.is_empty()) {
        Some(s) => s.iter().take(MAX_STEPS).map(|v| tune_of(v, default_pl)).collect(),
        None => default_sweep(default_pl),
    };
    if !steps.contains(&baseline) {
        steps.push(baseline);
    }
    steps
}

pub fn running() -> bool {
    JOB.lock().as_ref().is_some_and(|j| j.state == "running")
}

fn update(f: impl FnOnce(&mut Job)) {
    if let Some(j) = JOB.lock().as_mut() {
        f(j);
    }
}

fn set_stage(stage: &str, dur_ms: i64) {
    let now = now_ms();
    update(|j| {
        j.stage = stage.into();
        j.stage_started_ms = now;
        j.stage_ends_ms = now + dur_ms;
    });
}

/// `GET /miner/benchmark`.
pub fn get(m: &Miner) -> Value {
    if let Some(j) = JOB.lock().as_ref() {
        return serde_json::to_value(j).unwrap_or_default();
    }
    std::fs::read_to_string(m.dir.join("bench-last.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| json!({ "state": "idle" }))
}

/// `DELETE /miner/benchmark`.
pub fn cancel() -> Value {
    if running() {
        CANCEL.store(true, Ordering::SeqCst);
        let now = now_ms();
        update(|j| {
            j.state = "cancelled".into();
            j.stage = "restoring".into();
            j.stage_started_ms = now;
            j.stage_ends_ms = now;
        });
    }
    json!({ "ok": true })
}

/// `POST /miner/benchmark {coin, goal?, sweep?}` → `{id}`.
pub async fn start(m: Arc<Miner>, body: Value) -> ApiResult<Value> {
    let id = body.get("coin").and_then(Value::as_str).unwrap_or("prl").to_ascii_lowercase();
    let def = coins::coin(&id).filter(|d| d.device == Device::Gpu).ok_or_else(|| ApiError::bad("The benchmark tunes GPU coins — pick a GPU coin"))?;
    if running() {
        return Err(ApiError::Conflict("A benchmark is already running".into()));
    }
    let now = now_ms();
    let job = {
        let st = m.st.lock();
        if st.coins[def.id].state != "mining" {
            return Err(ApiError::Conflict(format!("{} isn't mining — start it first", def.name)));
        }
        let default_pl = st.gpu.power_limit_default_w;
        let cfg_oc = st.cfg.gpu_oc;
        let baseline = tune_of(
            &json!({ "gpu_intensity": st.cfg.coin(def.id).gpu_intensity, "power_limit_w": cfg_oc.power_limit_w, "core_lock_mhz": cfg_oc.core_lock_mhz, "mem_offset_mhz": cfg_oc.mem_offset_mhz }),
            default_pl,
        );
        let steps = plan(body.get("sweep").and_then(Value::as_array), baseline, default_pl);
        Job {
            id: format!("bench-{:x}", now),
            state: "running".into(),
            coin: def.id.into(),
            unit: def.unit.into(),
            goal: body.get("goal").and_then(Value::as_str).map(|s| s.chars().take(40).collect()),
            steps,
            idx: -1,
            stage: "applying".into(),
            stage_started_ms: now,
            stage_ends_ms: now + 5_000,
            started_ms: now,
            finished_ms: None,
            baseline,
            perf_mode: m.ctx.hub().latest("perf").and_then(|p| p.get("mode").and_then(Value::as_str).map(String::from)),
            power_limit_w: st.gpu.power_limit_w,
            driver_version: st.gpu.driver_version.clone(),
            points: Vec::new(),
            error: None,
        }
    };
    let jid = job.id.clone();
    CANCEL.store(false, Ordering::SeqCst);
    *JOB.lock() = Some(job);
    m.ctx.timeline().info("miner", format!("GPU benchmark started ({})", def.name));
    tokio::spawn(async move { run(m).await });
    Ok(json!({ "id": jid }))
}

/// Sleep up to `ms`, returning early (Err) on cancel or when the coin stops.
async fn wait(m: &Miner, coin: &str, ms: i64, until_mining: bool) -> Result<(), String> {
    let end = now_ms() + ms;
    while now_ms() < end {
        if CANCEL.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let (state, desired) = {
            let st = m.st.lock();
            (st.coins.get(coin).map(|c| c.state).unwrap_or("stopped"), st.p.desired.contains(coin))
        };
        if !desired || matches!(state, "stopped" | "failed" | "unavailable") {
            let name = coins::coin(coin).map(|d| d.name).unwrap_or(coin);
            return Err(format!("{name} stopped during the benchmark"));
        }
        if until_mining && state == "mining" {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    if until_mining {
        return Err("The miner didn't come back after applying the step".into());
    }
    Ok(())
}

async fn run_steps(m: &Miner) -> Result<(), String> {
    let Some((coin, steps, baseline)) = JOB.lock().as_ref().map(|j| (j.coin.clone(), j.steps.clone(), j.baseline)) else { return Ok(()) };
    let cid: &'static str = coins::coin(&coin).map(|d| d.id).ok_or("unknown coin")?;
    let mut intensity = baseline.gpu_intensity;
    for (idx, step) in steps.iter().enumerate() {
        update(|j| j.idx = idx as i64);
        let restart = step.gpu_intensity != intensity;
        set_stage("applying", if restart { 60_000 } else { 5_000 });
        let mut notes: Vec<String> = Vec::new();
        if let Err(e) = m.apply_oc(step.oc()).await {
            notes.push(e);
        }
        if step.mem_offset_mhz.is_some() {
            notes.push("memory offset not applied (unsupported)".into());
        }
        if restart {
            {
                let mut st = m.st.lock();
                st.bench_intensity = Some((cid, step.gpu_intensity));
                if let Some(rt) = st.coins.get_mut(cid) {
                    rt.restart_pending = true;
                }
            }
            intensity = step.gpu_intensity;
            tokio::time::sleep(Duration::from_secs(3)).await;
            wait(m, cid, APPLY_MAX_MS, true).await?;
        }
        set_stage("settling", SETTLE_MS);
        wait(m, cid, SETTLE_MS, false).await?;
        set_stage("measuring", MEASURE_MS);
        let end = now_ms() + MEASURE_MS;
        let (mut hs, mut ts, mut ps, mut fs, mut hot) = (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
        let mut throttled = false;
        while now_ms() < end {
            wait(m, cid, SAMPLE_MS as i64, false).await?;
            let st = m.st.lock();
            let rt = &st.coins[cid];
            if rt.state != "mining" {
                continue;
            }
            if let Some(h) = rt.sample.as_ref().and_then(|s| s.hashrate) {
                hs.push(h);
            }
            st.gpu.temp_c.map(|t| ts.push(t));
            rt.sample.as_ref().and_then(|s| s.power_w).or(st.gpu.power_w).map(|p| ps.push(p));
            st.gpu.fan_pct.map(|f| fs.push(f));
            st.gpu.hotspot_c.map(|h| hot.push(h));
            throttled |= st.gpu_guard.state() != "normal" || st.gpu.temp_c.is_some_and(|t| t >= st.cfg.thermal.gpu_reduce_c);
        }
        let avg = |v: &[f64]| (!v.is_empty()).then(|| v.iter().sum::<f64>() / v.len() as f64);
        let r1 = |x: Option<f64>| x.map(|v| (v * 10.0).round() / 10.0);
        let point = BenchPoint {
            tune: *step,
            intensity: step.gpu_intensity,
            hashrate: avg(&hs).unwrap_or(0.0).round(),
            temp_c: r1(avg(&ts)),
            power_w: avg(&ps).map(f64::round),
            fan_pct: avg(&fs).map(f64::round),
            hotspot_c: avg(&hot).map(f64::round),
            throttled,
            samples: hs.len() as u32,
            note: (!notes.is_empty()).then(|| notes.join(" · ")),
        };
        update(|j| j.points.push(point));
    }
    Ok(())
}

async fn run(m: Arc<Miner>) {
    let res = run_steps(&m).await;
    // Restore the configured intensity + gpu_oc.
    set_stage("restoring", 5_000);
    let coin = JOB.lock().as_ref().map(|j| j.coin.clone()).unwrap_or_default();
    {
        let mut st = m.st.lock();
        if st.bench_intensity.take().is_some() {
            if let Some(rt) = st.coins.get_mut(coin.as_str()) {
                if rt.proc.is_some() {
                    rt.restart_pending = true;
                }
            }
        }
    }
    m.apply_gpu_oc().await;
    let now = now_ms();
    let (state, err) = match res {
        Ok(()) => ("done", None),
        Err(e) if e == "cancelled" => ("cancelled", None),
        Err(e) => ("error", Some(e)),
    };
    update(|j| {
        j.state = state.into();
        j.error = err.clone();
        j.finished_ms = Some(now);
        j.stage_started_ms = now;
        j.stage_ends_ms = now;
    });
    let snapshot = JOB.lock().clone();
    if let Some(j) = snapshot {
        if let Ok(text) = serde_json::to_string_pretty(&j) {
            let _ = std::fs::write(m.dir.join("bench-last.json"), text);
        }
        let msg = match state {
            "done" => format!("GPU benchmark finished — {} configurations measured", j.points.len()),
            "cancelled" => "GPU benchmark cancelled — settings restored".into(),
            _ => format!("GPU benchmark stopped: {}", err.unwrap_or_default()),
        };
        m.ctx.timeline().info("miner", msg);
    }
    CANCEL.store(false, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_steps() {
        let base = Tune { gpu_intensity: 20, ..Default::default() };
        let s = plan(None, base, Some(175.0));
        assert_eq!(s.len(), 8);
        assert_eq!(s[0], Tune::default());
        assert_eq!(s[6], Tune { gpu_intensity: 18, power_limit_w: Some(70.0), core_lock_mhz: Some(1500.0), mem_offset_mhz: Some(1000.0) });
        assert_eq!(s[7], base);
        // client sweep: capped, normalised; a cap at/above the default limit means no cap
        let sweep: Vec<Value> = (0..20).map(|i| json!({"gpu_intensity": i * 3, "power_limit_w": 180})).collect();
        let s = plan(Some(&sweep), Tune::default(), Some(175.0));
        assert_eq!(s.len(), MAX_STEPS);
        assert_eq!(s[11].gpu_intensity, 32);
        assert_eq!(s[1].power_limit_w, None);
        assert_eq!(tune_of(&json!({"power_limit_w": 40}), None).power_limit_w, Some(60.0));
    }
}
