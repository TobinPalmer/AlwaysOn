//! Background anomaly watcher: cheap local heuristics on the hub snapshot every few minutes;
//! only when something looks odd (and under a hard hourly rate limit) the fast model is asked for
//! a short explanation, which is emitted as an `alert` and logged to the timeline. When one
//! AlwaysOn action would directly fix it, the model may suggest it; that becomes the finding's
//! `proposal` (confirmed via `/ai/actions/confirm` like any other).
use ao_core::timeline::Level;
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::context::{self, DigestOpts};
use crate::Ai;

#[derive(Debug, Clone, Serialize)]
pub struct Flag {
    /// Stable key used for de-duplication (e.g. `cpu_temp`, `miner_hashrate:eth`).
    pub key: String,
    pub title: String,
    /// Compact facts that triggered the flag.
    pub detail: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct Anomaly {
    pub ts: i64,
    pub flags: Vec<Flag>,
    pub title: String,
    pub explanation: Option<String>,
    pub model: Option<String>,
    pub error: Option<String>,
    /// One-tap fix suggested by the model (`null` when none).
    pub proposal: Option<crate::protocol::Proposal>,
}

#[derive(Default)]
struct Sample {
    cpu_temp: Option<f64>,
    gpu_temps: Vec<f64>,
    cpu_usage: Option<f64>,
    hashrates: HashMap<String, f64>,
    rejected_ratio: HashMap<String, f64>,
}

#[derive(Default)]
pub struct AnomalyState {
    prev: Mutex<Option<Sample>>,
    /// consecutive high-CPU samples
    cpu_high: Mutex<u32>,
    recent: Mutex<VecDeque<Anomaly>>,
    sent: Mutex<VecDeque<Instant>>,
    seen: Mutex<HashMap<String, Instant>>,
    running: tokio::sync::Mutex<()>,
    last_check: Mutex<Option<Value>>,
}

impl AnomalyState {
    pub fn recent(&self) -> Vec<Anomaly> {
        self.recent.lock().iter().rev().cloned().collect()
    }
    pub fn last_check(&self) -> Option<Value> {
        self.last_check.lock().clone()
    }
}

fn f(v: &Value, path: &[&str]) -> Option<f64> {
    let mut cur = v;
    for p in path {
        cur = cur.get(p)?;
    }
    cur.as_f64()
}

fn pct(used: Option<f64>, total: Option<f64>) -> Option<f64> {
    match (used, total) {
        (Some(u), Some(t)) if t > 0.0 => Some(u / t * 100.0),
        _ => None,
    }
}

/// Run heuristics over the current hub snapshot. Pure apart from updating `prev`.
fn heuristics(ai: &Ai) -> Vec<Flag> {
    let hub = ai.ctx.hub();
    let mut flags = Vec::new();
    let mut cur = Sample::default();
    let prev = ai.anomalies.prev.lock().take();
    let mut flag = |key: String, title: String, detail: Value| flags.push(Flag { key, title, detail });

    if let Some(sys) = hub.latest("system") {
        let sys = &*sys;
        // CPU temperature
        if let Some(t) = f(sys, &["cpu", "temp_c"]) {
            cur.cpu_temp = Some(t);
            let jump = prev.as_ref().and_then(|p| p.cpu_temp).map(|p| t - p).unwrap_or(0.0);
            if t >= 92.0 {
                flag("cpu_temp".into(), format!("CPU very hot ({t:.0} °C)"), json!({"cpu_temp_c": t}));
            } else if jump >= 18.0 && t >= 75.0 {
                flag("cpu_temp_jump".into(), format!("CPU temperature jumped {jump:.0} °C"), json!({"cpu_temp_c": t, "jump_c": jump}));
            }
        }
        // CPU usage sustained
        if let Some(u) = f(sys, &["cpu", "usage"]) {
            cur.cpu_usage = Some(u);
            let mut hi = ai.anomalies.cpu_high.lock();
            if u >= 88.0 {
                *hi += 1;
            } else {
                *hi = 0;
            }
            if *hi >= 2 {
                flag("cpu_usage".into(), format!("CPU busy for a while ({u:.0}%)"), json!({"cpu_usage": u, "samples_high": *hi}));
            }
        }
        // GPUs
        if let Some(gpus) = sys.get("gpu").and_then(Value::as_array) {
            for (i, g) in gpus.iter().enumerate() {
                if let Some(t) = f(g, &["temp_c"]) {
                    cur.gpu_temps.push(t);
                    let jump = prev.as_ref().and_then(|p| p.gpu_temps.get(i).copied()).map(|p| t - p).unwrap_or(0.0);
                    let name = g.get("name").and_then(Value::as_str).unwrap_or("GPU");
                    if t >= 86.0 {
                        flag(format!("gpu_temp:{i}"), format!("{name} very hot ({t:.0} °C)"), json!({"gpu": name, "temp_c": t, "usage": g.get("usage"), "power_w": g.get("power_w"), "fan_pct": g.get("fan_pct")}));
                    } else if jump >= 18.0 && t >= 70.0 {
                        flag(format!("gpu_temp_jump:{i}"), format!("{name} temperature jumped {jump:.0} °C"), json!({"gpu": name, "temp_c": t, "jump_c": jump}));
                    }
                }
            }
        }
        // Memory
        let mem_pct = pct(f(sys, &["mem", "used"]), f(sys, &["mem", "total"]));
        if let Some(p) = mem_pct.filter(|p| *p >= 93.0) {
            flag("mem".into(), format!("Memory almost full ({p:.0}%)"), json!({"mem_used_pct": p}));
        }
        // Disks
        if let Some(disks) = sys.get("disks").and_then(Value::as_array) {
            for d in disks {
                let total = f(d, &["total"]).unwrap_or(0.0);
                if total < 4e9 {
                    continue; // ignore tiny/boot partitions
                }
                if let Some(p) = pct(f(d, &["used"]), Some(total)).filter(|p| *p >= 96.0) {
                    let mount = d.get("mount").and_then(Value::as_str).unwrap_or("?");
                    flag(format!("disk:{mount}"), format!("Disk {mount} almost full ({p:.0}%)"), json!({"mount": mount, "used_pct": p, "free_gb": (total - f(d, &["used"]).unwrap_or(0.0)) / 1e9}));
                }
            }
        }
        // Battery draining fast
        if let Some(b) = sys.get("battery").filter(|b| b.is_object()) {
            let discharging = b.get("state").and_then(Value::as_str).map(|s| s.to_lowercase().contains("discharg")).unwrap_or(false);
            let w = f(b, &["power_w"]).unwrap_or(0.0).abs();
            let p = f(b, &["percent"]).unwrap_or(100.0);
            if discharging && (w >= 45.0 || p <= 8.0) {
                flag("battery".into(), if p <= 8.0 { format!("Battery critically low ({p:.0}%)") } else { format!("Battery draining fast ({w:.0} W)") }, json!({"percent": p, "power_w": w}));
            }
        }
    }

    // Miner: hashrate drop / rejected shares rising while running.
    if let Some(m) = hub.latest("miner") {
        if let Some(coins) = m.get("coins").and_then(Value::as_array) {
            for c in coins {
                let running = c.get("running").and_then(Value::as_bool).unwrap_or(false);
                let id = c.get("id").or(c.get("symbol")).and_then(Value::as_str).unwrap_or("coin").to_string();
                let hr = f(c, &["hashrate"]).unwrap_or(0.0);
                if !running {
                    continue;
                }
                cur.hashrates.insert(id.clone(), hr);
                if let Some(p) = prev.as_ref().and_then(|p| p.hashrates.get(&id)).copied() {
                    if p > 0.0 && hr < p * 0.6 {
                        flag(format!("miner_hashrate:{id}"), format!("{id} hashrate dropped {:.0}%", (1.0 - hr / p) * 100.0), json!({"coin": id, "hashrate": hr, "previous": p, "unit": c.get("hashrate_unit")}));
                    }
                }
                let acc = f(c, &["accepted"]).unwrap_or(0.0);
                let rej = f(c, &["rejected"]).unwrap_or(0.0);
                if acc + rej >= 20.0 {
                    let ratio = rej / (acc + rej);
                    cur.rejected_ratio.insert(id.clone(), ratio);
                    let before = prev.as_ref().and_then(|p| p.rejected_ratio.get(&id)).copied().unwrap_or(0.0);
                    if ratio >= 0.08 && ratio > before + 0.02 {
                        flag(format!("miner_rejected:{id}"), format!("{id} rejected shares rising ({:.0}%)", ratio * 100.0), json!({"coin": id, "accepted": acc, "rejected": rej}));
                    }
                }
            }
        }
        if let Some(state) = m.get("state").and_then(Value::as_str) {
            if state.eq_ignore_ascii_case("error") || state.eq_ignore_ascii_case("crashed") {
                flag("miner_state".into(), "Miner reported an error".into(), json!({"state": state, "message": m.get("message")}));
            }
        }
    }

    // Processes (if a processes topic exists): a single process hogging the CPU.
    if let Some(p) = hub.latest("processes") {
        let list = p.get("processes").or(p.get("top")).and_then(Value::as_array).or(p.as_array());
        if let Some(list) = list {
            for pr in list.iter().take(5) {
                let cpu = f(pr, &["cpu"]).or(f(pr, &["cpu_pct"])).unwrap_or(0.0);
                let name = pr.get("name").and_then(Value::as_str).unwrap_or("?");
                if cpu >= 60.0 && !name.to_lowercase().contains("miner") && !["xmrig", "lolminer", "t-rex", "gminer", "nbminer", "teamredminer"].iter().any(|n| name.to_lowercase().contains(n)) {
                    flag(format!("proc:{name}"), format!("{name} using {cpu:.0}% CPU"), json!({"name": name, "pid": pr.get("pid"), "cpu": cpu, "mem": pr.get("mem")}));
                }
            }
        }
    }

    *ai.anomalies.prev.lock() = Some(cur);
    flags
}

/// Check now. `force` bypasses de-duplication (still rate limited) and always returns the flags.
pub async fn check_now(ai: &Arc<Ai>, force: bool) -> Value {
    let _g = ai.anomalies.running.lock().await;
    let flags = heuristics(ai);
    let cfg = ai.cfg();
    let now = Instant::now();
    // drop flags already explained within the last hour (unless forced)
    let fresh: Vec<Flag> = {
        let mut seen = ai.anomalies.seen.lock();
        seen.retain(|_, t| now.duration_since(*t) < Duration::from_secs(3600));
        flags.iter().filter(|fl| force || !seen.contains_key(&fl.key)).cloned().collect()
    };
    let mut out = json!({"ts": ao_core::now_ms(), "flags": flags, "new": fresh.len(), "rate_limited": false, "explanation": null, "proposal": null});
    if fresh.is_empty() || !ai.ready() {
        *ai.anomalies.last_check.lock() = Some(out.clone());
        return out;
    }
    let limited = {
        let mut sent = ai.anomalies.sent.lock();
        while sent.front().is_some_and(|t| now.duration_since(*t) > Duration::from_secs(3600)) {
            sent.pop_front();
        }
        if sent.len() as u32 >= cfg.anomaly_max_per_hour {
            true
        } else {
            sent.push_back(now);
            false
        }
    };
    if limited {
        out["rate_limited"] = json!(true);
        *ai.anomalies.last_check.lock() = Some(out.clone());
        return out;
    }
    {
        let mut seen = ai.anomalies.seen.lock();
        for fl in &fresh {
            seen.insert(fl.key.clone(), now);
        }
    }
    let digest = context::digest(&ai.ctx, &DigestOpts { timeline: 8, max_chars: 3500, topics: Some(&["system", "miner", "perf", "processes"]) });
    let prompt = format!(
        "Anomaly detector flagged: {}\nPC state: {}\n\nAvailable AlwaysOn actions:\n{}\n\nIn 2-3 short sentences: the most likely cause and what the user could do. No headings. Only if one of the actions above directly fixes or relieves it, add one ```actions block with exactly one item ({{\"action\", \"args\", \"reason\", \"effect\"}}; `effect` = the expected result in a few words); otherwise no actions block. For heat, a lower GPU power limit (a `*.set_power_limit` action, if listed) or Silent performance mode are the usual fixes.",
        serde_json::to_string(&fresh).unwrap_or_default(),
        serde_json::to_string(&digest).unwrap_or_default(),
        context::actions_text(&ai.ctx)
    );
    let title = if fresh.len() == 1 { fresh[0].title.clone() } else { format!("{} (+{} more)", fresh[0].title, fresh.len() - 1) };
    let r = ai.generate("anomaly", cfg.fast_model.clone(), prompt, None).await;
    let mut anomaly = Anomaly { ts: ao_core::now_ms(), flags: fresh, title: title.clone(), explanation: None, model: None, error: None, proposal: None };
    match r {
        Ok(r) => {
            let (text, items) = crate::protocol::split_actions(&r.text);
            let text = text.trim().to_string();
            let proposal = ai.proposals.create(&ai.ctx, "anomaly", items.into_iter().take(1).collect()).into_iter().next();
            out["proposal"] = json!(proposal);
            anomaly.proposal = proposal;
            ai.ctx.hub().emit("alert", json!({"level": "warning", "title": title, "body": text, "source": "ai"}));
            ai.ctx.timeline().push("ai", Level::Warning, title.clone(), Some(text.clone()));
            out["explanation"] = json!(text);
            out["model"] = json!(r.model);
            anomaly.explanation = Some(text);
            anomaly.model = Some(r.model);
        }
        Err(e) => {
            // still surface the raw heuristic
            ai.ctx.hub().emit("alert", json!({"level": "warning", "title": title, "body": "", "source": "ai"}));
            ai.ctx.timeline().push("ai", Level::Warning, title.clone(), None);
            out["error"] = json!(e);
            anomaly.error = Some(e);
        }
    }
    {
        let mut rec = ai.anomalies.recent.lock();
        rec.push_back(anomaly);
        while rec.len() > 20 {
            rec.pop_front();
        }
    }
    *ai.anomalies.last_check.lock() = Some(out.clone());
    out
}

pub fn spawn_loop(ai: Arc<Ai>) {
    tokio::spawn(async move {
        // let other modules publish a few samples first
        tokio::time::sleep(Duration::from_secs(120)).await;
        loop {
            let cfg = ai.cfg();
            if cfg.anomalies_enabled && ai.ready() {
                let _ = check_now(&ai, false).await;
            }
            tokio::time::sleep(Duration::from_secs(cfg.anomaly_interval_s.max(60))).await;
        }
    });
}
