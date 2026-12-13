//! The miner supervisor: owns BzMiner processes, polls their APIs, applies the thermal guard and
//! mining rules, tracks earnings and publishes the `miner` topic.
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use ao_core::timeline::Level;
use ao_core::{now_ms, ApiError, ApiResult, Ctx};

use crate::bzminer::{self, MiningState, Sample};
use crate::coins::{self, Device};
use crate::config::MinerConfig;
use crate::history::{self, Point};
use crate::pool::{self, Account, Network};
use crate::proc::{self, Proc};
use crate::rules::{self, RulesView};
use crate::thermal::{self, Guard, Limits, ThermalView};

const LOG_CAP: usize = 2000;
const STARTUP_GRACE_MS: i64 = 90_000;
const RESUME_WINDOW_MS: i64 = 10 * 60_000;

#[derive(Debug, Clone, Serialize)]
pub struct LogLine {
    pub ts: i64,
    pub coin: String,
    pub stream: String,
    pub line: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Market {
    pub prices: BTreeMap<String, f64>,
    pub network: BTreeMap<String, Network>,
    pub prices_ms: i64,
    pub network_ms: BTreeMap<String, i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DayBaseline {
    pub date: String,
    pub totals: BTreeMap<String, f64>,
}

/// Persisted to `<data>/miner/state.json`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Persisted {
    pub desired: BTreeSet<String>,
    pub paused: BTreeSet<String>,
    pub saved_ms: i64,
    pub total_mining_seconds: f64,
    pub day: Option<DayBaseline>,
    pub last_payment_ts: BTreeMap<String, i64>,
    pub accounts: BTreeMap<String, Account>,
    pub accounts_ms: BTreeMap<String, i64>,
    pub market: Market,
    pub session_started_ms: Option<i64>,
    pub session_baseline: BTreeMap<String, f64>,
    /// Result of the last legacy (Python pearl) import.
    pub legacy_import: Option<LegacyImport>,
    /// "Mine Anyway": mining rules are bypassed until this time (ms) ...
    pub override_until_ms: Option<i64>,
    /// ... or until this game exits (exe name as shown in the hold reason).
    pub override_app: Option<String>,
    /// USD price at receipt time per payment (`"<coin>:<tx>"`).
    pub payment_prices: BTreeMap<String, f64>,
    /// Auto-switch history (newest last, capped).
    pub switches: VecDeque<crate::switch::SwitchEvent>,
    /// Measured hashrate/power per coin (for auto-switch profitability).
    pub perf: BTreeMap<String, crate::switch::Perf>,
    /// Devices auto-switch idled because nothing was profitable (`"gpu"`/`"cpu"`).
    pub auto_idle: BTreeSet<String>,
    pub last_switch_ms: BTreeMap<String, i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LegacyImport {
    pub imported_ms: i64,
    pub mining_seconds: Option<f64>,
    pub history_points: usize,
    pub fields: usize,
    pub coins: Vec<String>,
}

#[derive(Default)]
pub struct CoinRt {
    pub proc: Option<Proc>,
    pub external: bool,
    pub api: Option<MiningState>,
    pub sample: Option<Sample>,
    pub api_ok_ms: i64,
    pub last_probe_ms: i64,
    pub disconnected_since: Option<i64>,
    pub api_stopped_since: Option<i64>,
    pub healthy_since: Option<i64>,
    pub restarts: u32,
    pub next_retry_ms: Option<i64>,
    pub failed: bool,
    pub error: Option<String>,
    pub recoverable: bool,
    pub hashrates: VecDeque<f64>,
    pub hashrate_drop: bool,
    /// When the current drop was first detected, its baseline (H/s) and depth (% below baseline).
    pub drop_since_ms: Option<i64>,
    pub drop_baseline: f64,
    pub drop_pct: f64,
    pub stopping: bool,
    pub restart_pending: bool,
    pub state: &'static str,
    pub mining_since: Option<i64>,
    /// Mining on `backup_pool` after the primary pool dropped.
    pub use_backup: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct GpuView {
    pub name: Option<String>,
    pub temp_c: Option<f64>,
    pub hotspot_c: Option<f64>,
    /// Memory junction temperature (BzMiner or nvidia-smi `temperature.memory`; null on most GeForce cards).
    pub mem_temp_c: Option<f64>,
    pub power_w: Option<f64>,
    pub power_limit_w: Option<f64>,
    pub fan_pct: Option<f64>,
    pub usage: Option<f64>,
    pub core_mhz: Option<f64>,
    pub mem_mhz: Option<f64>,
    pub vram_used_mib: Option<f64>,
    pub vram_total_mib: Option<f64>,
    pub temp_limit_c: f64,
    pub driver_version: Option<String>,
    pub power_limit_default_w: Option<f64>,
    pub power_limit_min_w: Option<f64>,
    pub power_limit_max_w: Option<f64>,
}

pub struct State {
    pub cfg: MinerConfig,
    pub p: Persisted,
    pub coins: BTreeMap<&'static str, CoinRt>,
    pub gpu_guard: Guard,
    pub cpu_guard: Guard,
    pub hold: Option<String>,
    pub hold_clear_since: Option<i64>,
    pub rules: RulesView,
    pub game: Option<String>,
    pub last_proc_scan_ms: i64,
    pub binary_ok: Option<bool>,
    /// Retry time and current message for the CyberGhost preflight.
    pub vpn_start: Option<(i64, String)>,
    pub last_wallet_launch_ms: i64,
    pub binary_checked_ms: i64,
    pub dev_fees: BTreeMap<String, f64>,
    pub gpu: GpuView,
    pub cpu_temp: Option<f64>,
    pub last_tick_ms: i64,
    pub last_save_ms: i64,
    pub last_hist_ms: i64,
    pub last_smi_ms: i64,
    pub account_errors: BTreeMap<String, String>,
    pub market_error: Option<String>,
    pub was_active: bool,
    pub ready: bool,
    pub client: bzminer::Client,
    /// Benchmark step override: GPU intensity for one coin.
    pub bench_intensity: Option<(&'static str, u32)>,
    /// What AlwaysOn last applied to the GPU (`[miner] gpu_oc`) and the last error.
    pub gpu_oc: crate::gpu::OcState,
}

pub struct Miner {
    pub ctx: Ctx,
    pub dir: PathBuf,
    pub st: Mutex<State>,
    pub logs: Mutex<VecDeque<LogLine>>,
    pub hist: Mutex<history::Store>,
    pub op: tokio::sync::Mutex<()>,
    pub web: reqwest::Client,
    sys: Mutex<Option<sysinfo::System>>,
}

enum Op {
    Spawn(&'static str),
    Stop(&'static str),
    Api(&'static str, u16, &'static str),
}

fn device_guard(st: &State, d: Device) -> &Guard {
    match d {
        Device::Gpu => &st.gpu_guard,
        Device::Cpu => &st.cpu_guard,
    }
}

#[cfg(windows)]
fn pearl_wallet_exe() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    let p = PathBuf::from(local).join("Programs").join("Pearl Wallet").join("Pearl Wallet.exe");
    p.is_file().then_some(p)
}

/// Consume a short-lived, one-use guard written by the local upgrade procedure.
/// Malformed, expired or excessively long-lived guards never suppress cleanup.
fn take_upgrade_preserve_guard(dir: &std::path::Path, now: i64) -> bool {
    let path = dir.join("preserve-running-on-upgrade.json");
    let Ok(contents) = std::fs::read(&path) else { return false };
    let _ = std::fs::remove_file(&path);
    let value: serde_json::Value = match serde_json::from_slice(&contents) { Ok(v) => v, Err(_) => return false };
    let Some(expiry) = value.get("expires_ms").and_then(serde_json::Value::as_i64) else { return false };
    expiry >= now && expiry.saturating_sub(now) <= 300_000
}

fn local_date() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn median(v: &[f64]) -> f64 {
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    if s.is_empty() {
        0.0
    } else if s.len() % 2 == 1 {
        s[s.len() / 2]
    } else {
        (s[s.len() / 2 - 1] + s[s.len() / 2]) / 2.0
    }
}

/// Hashrate drop: median of the last 3 samples < 70 % of the median before them (8+ samples).
/// Returns `(baseline, current)` medians when the hashrate has dropped.
pub fn hashrate_drop_stats(h: &VecDeque<f64>) -> Option<(f64, f64)> {
    if h.len() < 8 {
        return None;
    }
    let v: Vec<f64> = h.iter().copied().collect();
    let (old, new) = v.split_at(v.len() - 3);
    let base = median(old);
    let cur = median(new);
    (base > 0.0 && cur < 0.7 * base).then_some((base, cur))
}

/// Aggregate coin states into one status (same precedence as the Python dashboard).
pub fn aggregate(states: &[(&str, Option<bool>)], stopping: bool) -> &'static str {
    let has = |s: &str| states.iter().any(|(x, _)| *x == s);
    if stopping {
        return "stopping";
    }
    if has("mining") {
        let mining: Vec<_> = states.iter().filter(|(s, _)| *s == "mining").collect();
        return if mining.iter().all(|(_, c)| *c == Some(false)) { "retrying" } else { "mining" };
    }
    for t in ["starting", "retrying", "cooling", "stopping"] {
        if has(t) {
            return match t {
                "starting" => "starting",
                "retrying" => "retrying",
                "cooling" => "cooling",
                _ => "stopping",
            };
        }
    }
    if has("paused") {
        "paused"
    } else if has("failed") {
        "failed"
    } else if has("unavailable") {
        "unavailable"
    } else {
        "stopped"
    }
}

impl Miner {
    pub fn new(ctx: Ctx) -> Arc<Self> {
        let dir = ctx.paths().sub("miner");
        let _ = std::fs::create_dir_all(&dir);
        let mut cfg: MinerConfig = ctx.module_config("miner");
        cfg.retain_pearl();
        let mut p: Persisted = std::fs::read_to_string(dir.join("state.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        p.desired.retain(|id| id == "prl");
        p.paused.retain(|id| id == "prl");
        p.auto_idle.retain(|device| device == "gpu");
        let client = bzminer::Client::new(&cfg.api_host);
        let web = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .user_agent(concat!("AlwaysOn-miner/", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap_or_default();
        let coins = coins::ids().map(|id| (id, CoinRt { state: "stopped", ..Default::default() })).collect();
        Arc::new(Self {
            hist: Mutex::new(history::Store::new(&dir)),
            st: Mutex::new(State {
                gpu: GpuView { temp_limit_c: cfg.thermal.gpu_stop_c, ..Default::default() },
                cfg,
                p,
                coins,
                gpu_guard: Guard::default(),
                cpu_guard: Guard::default(),
                hold: None,
                hold_clear_since: None,
                rules: RulesView::default(),
                game: None,
                last_proc_scan_ms: 0,
                binary_ok: None,
                vpn_start: None,
                last_wallet_launch_ms: 0,
                binary_checked_ms: 0,
                dev_fees: BTreeMap::new(),
                cpu_temp: None,
                last_tick_ms: 0,
                last_save_ms: 0,
                last_hist_ms: 0,
                last_smi_ms: 0,
                account_errors: BTreeMap::new(),
                market_error: None,
                was_active: false,
                ready: false,
                client,
                bench_intensity: None,
                gpu_oc: Default::default(),
            }),
            ctx,
            dir,
            logs: Mutex::new(VecDeque::with_capacity(LOG_CAP)),
            op: tokio::sync::Mutex::new(()),
            web,
            sys: Mutex::new(None),
        })
    }

    // ---------- notifications / persistence ----------

    pub fn notify(&self, level: Level, title: &str, body: Option<String>, toast: bool) {
        self.ctx.timeline().push("miner", level, title, body.clone());
        if level != Level::Info {
            let lv = match level {
                Level::Success => "success",
                Level::Warning => "warning",
                Level::Error => "error",
                Level::Info => "info",
            };
            self.ctx.hub().emit("alert", json!({ "level": lv, "title": title, "body": body, "source": "miner" }));
        }
        if toast && self.st.lock().cfg.notify_desktop {
            self.ctx.notify_desktop(title, body.as_deref().unwrap_or(""));
        }
    }

    pub fn save_state(&self) {
        let text = {
            let mut st = self.st.lock();
            st.p.saved_ms = now_ms();
            st.last_save_ms = st.p.saved_ms;
            serde_json::to_string_pretty(&st.p).unwrap_or_default()
        };
        let path = self.dir.join("state.json");
        let tmp = self.dir.join("state.json.tmp");
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(tmp, path);
        }
    }

    pub(crate) fn push_log(&self, coin: &str, stream: &str, line: &str) {
        let l = LogLine { ts: now_ms(), coin: coin.into(), stream: stream.into(), line: line.chars().take(1000).collect() };
        self.ctx.hub().emit("miner.log", &l);
        let mut logs = self.logs.lock();
        if logs.len() >= LOG_CAP {
            logs.pop_front();
        }
        logs.push_back(l);
    }

    pub fn log_tail(&self, lines: usize, coin: Option<&str>) -> Vec<LogLine> {
        let logs = self.logs.lock();
        let mut v: Vec<LogLine> = logs.iter().rev().filter(|l| coin.is_none_or(|c| l.coin == c)).take(lines).cloned().collect();
        v.reverse();
        v
    }

    fn last_error_line(&self, coin: &str) -> Option<String> {
        let logs = self.logs.lock();
        logs.iter()
            .rev()
            .filter(|l| l.coin == coin)
            .take(30)
            .find(|l| {
                let s = l.line.to_ascii_lowercase();
                l.stream == "stderr" || s.contains("error") || s.contains("fail")
            })
            .map(|l| l.line.chars().take(300).collect())
    }

    // ---------- startup ----------

    pub async fn boot(self: &Arc<Self>) {
        let ctx = self.ctx.clone();
        // One-time legacy import (before auto-start so wallets are there).
        if !self.st.lock().cfg.legacy.imported {
            match self.import_legacy(false).await {
                Ok(v) => tracing::info!("miner legacy import: {v}"),
                Err(e) => tracing::warn!("miner legacy import skipped: {e}"),
            }
        }
        let path = self.st.lock().cfg.bzminer_path.clone();
        let ok = proc::binary_ok(&ctx, &path).await;
        {
            let mut st = self.st.lock();
            st.binary_ok = Some(ok);
            st.binary_checked_ms = now_ms();
        }
        if ok {
            // A deliberate in-place agent upgrade can request a one-time
            // handoff: leave existing miners alive and discover their APIs on
            // the first reconciliation. Normal crash cleanup is unchanged.
            if take_upgrade_preserve_guard(&self.dir, now_ms()) {
                self.ctx.timeline().info("miner", "Preserving running miners during agent upgrade");
            } else {
                let n = proc::sweep(&ctx, None).await;
                if n > 0 {
                    self.notify(Level::Info, &format!("Stopped {n} leftover BzMiner process(es) from a previous run"), None, false);
                }
            }
            let me = self.clone();
            tokio::spawn(async move { me.load_dev_fees().await });
        }
        if self.st.lock().cfg.gpu_oc != crate::config::GpuOc::default() {
            self.apply_gpu_oc().await;
        }
        {
            let mut st = self.st.lock();
            let now = now_ms();
            let cfg = st.cfg.clone();
            if cfg.enabled && cfg.auto_start {
                let coins: BTreeSet<String> =
                    cfg.default_coins.iter().filter(|c| cfg.coin(c).enabled && !cfg.coin(c).wallet.is_empty()).cloned().collect();
                if !coins.is_empty() {
                    ctx.timeline().info("miner", format!("Auto-starting mining ({})", coins.iter().cloned().collect::<Vec<_>>().join(", ")));
                }
                st.p.desired = coins;
            } else if !(cfg.enabled && cfg.resume_after_restart && now - st.p.saved_ms < RESUME_WINDOW_MS) {
                st.p.desired.clear();
                st.p.paused.clear();
            } else if !st.p.desired.is_empty() {
                ctx.timeline().info("miner", "Resuming mining after agent restart");
            }
            st.ready = true;
        }
        self.save_state();
    }

    async fn load_dev_fees(&self) {
        let path = self.st.lock().cfg.bzminer_path.clone();
        if let Some(v) = proc::list_algos(&self.ctx, &path).await {
            let fees = bzminer::parse_algos(&v);
            if !fees.is_empty() {
                self.st.lock().dev_fees = fees.into_iter().collect();
            }
        }
    }

    pub async fn import_legacy(&self, force: bool) -> anyhow::Result<Value> {
        let mut cfg = self.st.lock().cfg.clone();
        if cfg.legacy.imported && !force {
            anyhow::bail!("already imported (pass force=true to import again)");
        }
        let mut res = crate::legacy::import(&self.ctx, &mut cfg).await?;
        // Re-imports skip history the database already has.
        let have = crate::extras::existing_buckets(&self.hist.lock());
        res.history = crate::extras::new_points(&res.history, &have);
        if !res.found_any && !res.reachable {
            anyhow::bail!("could not read {} (is WSL running?)", cfg.legacy.dir);
        }
        cfg.legacy.imported = true;
        if let Err(e) = cfg.validate() {
            anyhow::bail!("imported config is invalid: {e}");
        }
        self.ctx.save_module_config("miner", &cfg)?;
        let n_hist = res.history.len();
        {
            let mut st = self.st.lock();
            st.cfg = cfg;
            if let Some(s) = res.mining_seconds {
                st.p.total_mining_seconds += s;
            }
            if res.found_any {
                st.p.legacy_import = Some(LegacyImport {
                    imported_ms: now_ms(),
                    mining_seconds: res.mining_seconds,
                    history_points: n_hist,
                    fields: res.fields,
                    coins: res.coins.iter().map(|c| c.to_string()).collect(),
                });
            }
        }
        if n_hist > 0 {
            let hist = self.hist.lock();
            let now = now_ms();
            let coarse = history::bucket(&res.history, history::COARSE_STEP_MS);
            let coarse: Vec<Point> = coarse.into_iter().filter(|p| p.ts >= now - history::COARSE_KEEP_MS).collect();
            let fine: Vec<Point> = res.history.iter().filter(|p| p.ts >= now - history::FINE_KEEP_MS).cloned().collect();
            let _ = history::append(&hist.coarse, &coarse);
            let _ = history::append(&hist.fine, &history::bucket(&fine, 30_000));
        }
        self.save_state();
        if res.found_any {
            self.notify(
                Level::Success,
                "Imported settings from the Python miner",
                Some(format!(
                    "{} coin(s), {} setting(s), {:.1} h mining time, {} history samples",
                    res.coins.len(),
                    res.fields,
                    res.mining_seconds.unwrap_or(0.0) / 3600.0,
                    n_hist
                )),
                false,
            );
        }
        Ok(json!({
            "found": res.found_any,
            "coins": res.coins,
            "fields": res.fields,
            "mining_seconds": res.mining_seconds,
            "history_points": n_hist,
        }))
    }

    // ---------- commands ----------

    fn resolve_coins(&self, coins: Option<Vec<String>>, fallback_desired: bool) -> ApiResult<Vec<&'static str>> {
        let st = self.st.lock();
        let list: Vec<String> = match coins {
            Some(c) if !c.is_empty() => c,
            _ if fallback_desired => {
                let d: Vec<String> = st.p.desired.iter().cloned().collect();
                if d.is_empty() {
                    coins::ids().map(String::from).collect()
                } else {
                    d
                }
            }
            _ => st.cfg.default_coins.iter().filter(|c| st.cfg.coin(c).enabled).cloned().collect(),
        };
        list.iter()
            .map(|c| coins::coin(&c.to_ascii_lowercase()).map(|d| d.id).ok_or_else(|| ApiError::bad(format!("unknown coin '{c}'"))))
            .collect()
    }

    pub(crate) fn check_can_mine(&self) -> ApiResult<()> {
        if !crate::platform::SUPPORTED {
            return Err(ApiError::unsupported("mining (BzMiner runs on Windows via WSL or Linux)"));
        }
        let st = self.st.lock();
        if !st.cfg.enabled {
            return Err(ApiError::bad("the miner is disabled in config ([miner] enabled = false)"));
        }
        if !st.ready {
            return Err(ApiError::Conflict("the miner is still starting up".into()));
        }
        Ok(())
    }

    pub async fn start(&self, coins: Option<Vec<String>>) -> ApiResult<Value> {
        self.check_can_mine()?;
        let ids = self.resolve_coins(coins, false)?;
        if ids.is_empty() {
            return Err(ApiError::bad("no coins selected (set [miner] default_coins or pass coins)"));
        }
        {
            let st = self.st.lock();
            for id in &ids {
                if st.cfg.coin(id).wallet.trim().is_empty() {
                    return Err(ApiError::bad(format!("{}: no wallet configured", coins::coin(id).unwrap().symbol)));
                }
            }
        }
        if self.st.lock().binary_ok != Some(true) {
            let path = self.st.lock().cfg.bzminer_path.clone();
            let ok = proc::binary_ok(&self.ctx, &path).await;
            self.st.lock().binary_ok = Some(ok);
            if !ok {
                return Err(ApiError::bad(format!("BzMiner not found or not executable at {path}")));
            }
        }
        {
            let mut st = self.st.lock();
            st.vpn_start = None;
            for id in &ids {
                st.p.desired.insert(id.to_string());
                st.p.paused.remove(*id);
                let rt = st.coins.get_mut(id).unwrap();
                rt.failed = false;
                rt.restarts = 0;
                rt.next_retry_ms = None;
                rt.error = None;
            }
        }
        self.clear_auto_idle(&ids);
        let names = ids.iter().map(|i| coins::coin(i).unwrap().symbol).collect::<Vec<_>>().join(", ");
        self.ctx.timeline().info("miner", format!("Mining start requested ({names})"));
        self.save_state();
        self.reconcile().await;
        Ok(self.status())
    }

    pub async fn stop(&self, coins: Option<Vec<String>>) -> ApiResult<Value> {
        // Restore application priorities before deliberately stopping the miner.
        if let Err(e) = crate::locked_in::set(self, false).await {
            tracing::warn!("Could not restore Locked In priorities while stopping miner: {e}");
        }
        let ids = match coins {
            Some(c) if !c.is_empty() => self.resolve_coins(Some(c), false)?,
            _ => coins::ids().collect(),
        };
        let mut external = Vec::new();
        {
            let mut st = self.st.lock();
            st.vpn_start = None;
            for id in &ids {
                st.p.desired.remove(*id);
                st.p.paused.remove(*id);
                let port = st.cfg.coin(id).api_port;
                let rt = st.coins.get_mut(id).unwrap();
                rt.failed = false;
                rt.next_retry_ms = None;
                if rt.external && rt.api.as_ref().is_some_and(|a| a.state != "stopped") {
                    external.push(port);
                }
            }
        }
        let client = self.st.lock().client.clone();
        for port in external {
            client.action(port, "stop").await;
        }
        self.clear_auto_idle(&ids);
        let names = ids.iter().map(|i| coins::coin(i).unwrap().symbol).collect::<Vec<_>>().join(", ");
        self.ctx.timeline().info("miner", format!("Mining stop requested ({names})"));
        self.save_state();
        self.reconcile().await;
        Ok(self.status())
    }

    /// Restart the given coins (default: everything running or wanted). Running processes are
    /// stopped and relaunched by the supervisor; idle ones are started. Clears failure/backoff.
    pub async fn restart(&self, coins: Option<Vec<String>>) -> ApiResult<Value> {
        self.check_can_mine()?;
        let ids: Vec<&'static str> = match coins {
            Some(c) if !c.is_empty() => self.resolve_coins(Some(c), false)?,
            _ => {
                let st = self.st.lock();
                coins::ids().filter(|id| st.p.desired.contains(*id) || st.coins[id].proc.is_some() || st.coins[id].external).collect()
            }
        };
        if ids.is_empty() {
            return Err(ApiError::Conflict("nothing is mining; start the miner instead".into()));
        }
        let mut cold = Vec::new();
        let mut external = Vec::new();
        {
            let mut st = self.st.lock();
            st.vpn_start = None;
            for id in &ids {
                let port = st.cfg.coin(id).api_port;
                st.p.paused.remove(*id);
                let rt = st.coins.get_mut(id).unwrap();
                if rt.external {
                    external.push(port);
                    continue;
                }
                rt.failed = false;
                rt.restarts = 0;
                rt.next_retry_ms = None;
                rt.error = None;
                if rt.proc.is_some() {
                    rt.restart_pending = true;
                } else {
                    cold.push(id.to_string());
                }
            }
        }
        // Sessions started outside AlwaysOn can only be bounced through their API.
        let client = self.st.lock().client.clone();
        for port in external {
            self.prepare_vpn().await?;
            self.ensure_pearl_wallet_open("prl").await;
            client.action(port, "stop").await;
            client.action(port, "start").await;
        }
        let names = ids.iter().map(|i| coins::coin(i).unwrap().symbol).collect::<Vec<_>>().join(", ");
        self.ctx.timeline().info("miner", format!("Mining restart requested ({names})"));
        if !cold.is_empty() {
            return self.start(Some(cold)).await;
        }
        self.save_state();
        self.reconcile().await;
        Ok(self.status())
    }

    pub async fn pause(&self, coins: Option<Vec<String>>, pause: bool) -> ApiResult<Value> {
        let ids = self.resolve_coins(coins, true)?;
        {
            let mut st = self.st.lock();
            for id in &ids {
                if pause {
                    st.p.paused.insert(id.to_string());
                } else {
                    st.p.paused.remove(*id);
                }
            }
        }
        self.ctx.timeline().info("miner", if pause { "Mining paused" } else { "Mining resumed" });
        self.save_state();
        self.reconcile().await;
        Ok(self.status())
    }

    pub async fn set_coins(&self, coins: Vec<String>) -> ApiResult<Value> {
        let ids = if coins.is_empty() { Vec::new() } else { self.resolve_coins(Some(coins), false)? };
        let stop: Vec<String> = {
            let st = self.st.lock();
            st.p.desired.iter().filter(|d| !ids.contains(&d.as_str())).cloned().collect()
        };
        if !stop.is_empty() {
            self.stop(Some(stop)).await?;
        }
        if ids.is_empty() {
            return Ok(self.status());
        }
        self.start(Some(ids.iter().map(|s| s.to_string()).collect())).await
    }

    pub async fn put_config(&self, mut new: MinerConfig) -> ApiResult<Value> {
        new.retain_pearl();
        new.validate().map_err(ApiError::bad)?;
        self.ctx.save_module_config("miner", &new)?;
        let mut restarted = Vec::new();
        let oc_changed;
        {
            let mut st = self.st.lock();
            let old = std::mem::replace(&mut st.cfg, new.clone());
            if old.cyberghost_on_start != new.cyberghost_on_start || old.vpn_on_start_name != new.vpn_on_start_name {
                st.vpn_start = None;
            }
            if old.api_host != new.api_host {
                st.client = bzminer::Client::new(&new.api_host);
            }
            if old.bzminer_path != new.bzminer_path {
                st.binary_ok = None;
            }
            st.gpu.temp_limit_c = new.thermal.gpu_stop_c;
            oc_changed = old.gpu_oc != new.gpu_oc;
            if !new.auto_switch {
                st.p.auto_idle.clear();
            }
            for id in coins::ids() {
                let changed = !old.coin(id).same_launch(&new.coin(id)) || old.bzminer_path != new.bzminer_path;
                if new.coin(id).backup().is_none() {
                    st.coins.get_mut(id).unwrap().use_backup = false;
                }
                let rt = st.coins.get_mut(id).unwrap();
                if changed && rt.proc.is_some() {
                    rt.restart_pending = true;
                    restarted.push(id);
                }
            }
            if !new.enabled {
                st.p.desired.clear();
            }
        }
        if self.st.lock().binary_ok.is_none() {
            let ok = proc::binary_ok(&self.ctx, &new.bzminer_path).await;
            self.st.lock().binary_ok = Some(ok);
        }
        self.ctx.timeline().info("miner", "Miner settings updated");
        if oc_changed {
            self.apply_gpu_oc().await;
        }
        self.reconcile().await;
        Ok(json!({ "ok": true, "config": new, "restarted": restarted }))
    }

    // ---------- the tick ----------

    fn vpn_target(cfg: &MinerConfig) -> String {
        cfg.vpn_on_start_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("CyberGhost")
            .to_string()
    }

    async fn prepare_vpn(&self) -> ApiResult<()> {
        let (on, target) = {
            let st = self.st.lock();
            (st.cfg.cyberghost_on_start, Self::vpn_target(&st.cfg))
        };
        if !on {
            return Ok(());
        }
        if target.eq_ignore_ascii_case("CyberGhost") {
            if self.ctx.actions().spec("vpn.cyberghost.prepare_mining").is_none() {
                return Err(ApiError::Conflict("CyberGhost mining setup is unavailable on this computer".into()));
            }
            self.ctx.actions().run(self.ctx.clone(), "vpn.cyberghost.prepare_mining", json!({})).await?;
            return Ok(());
        }
        if self.ctx.actions().spec("vpn.connect").is_none() {
            return Err(ApiError::Conflict("VPN module is unavailable on this computer".into()));
        }
        self.ctx.actions().run(self.ctx.clone(), "vpn.connect", json!({ "name": target })).await?;
        for _ in 0..10 {
            if self.ctx.hub().latest("vpn").is_some_and(|v| v["connected"].as_bool() == Some(true)) {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        if self.ctx.hub().latest("vpn").is_some_and(|v| v["connected"].as_bool() == Some(true)) {
            return Ok(());
        }
        Err(ApiError::Conflict(format!("Timed out waiting for {target} to connect before mining")))
    }

    async fn ready_to_start(&self, id: &str) -> bool {
        {
            let mut st = self.st.lock();
            if !st.cfg.cyberghost_on_start {
                return true;
            }
            if st.vpn_start.as_ref().is_some_and(|(retry, _)| *retry > now_ms()) {
                return false;
            }
            let target = Self::vpn_target(&st.cfg);
            st.vpn_start = Some((0, format!("Connecting {target} before mining…")));
        }
        self.publish();
        let result = self.prepare_vpn().await;
        let mut st = self.st.lock();
        if !st.cfg.enabled || !st.p.desired.contains(id) || st.p.paused.contains(id) {
            st.vpn_start = None;
            return false;
        }
        if let Err(err) = result {
            if st.cfg.cyberghost_on_start {
                st.vpn_start = Some((now_ms() + 30_000, err.to_string()));
                return false;
            }
        }
        st.vpn_start = None;
        true
    }

    async fn ensure_pearl_wallet_open(&self, id: &str) {
        if !cfg!(windows) || id != "prl" {
            return;
        }
        let is_open = self.scan_processes(vec!["pearl wallet".into()]).await.is_some();
        self.launch_pearl_wallet_if_needed(is_open).await;
    }

    async fn launch_pearl_wallet_if_needed(&self, is_open: bool) {
        if is_open {
            return;
        }
        let now = now_ms();
        {
            let mut st = self.st.lock();
            if st.last_wallet_launch_ms > 0 && now - st.last_wallet_launch_ms < 10_000 {
                return;
            }
            st.last_wallet_launch_ms = now;
        }
        if self.ctx.actions().spec("apps.launch").is_some() {
            if self.ctx.actions().run(self.ctx.clone(), "apps.launch", json!({ "id": "com.pearl.pearl.wallet" })).await.is_ok()
                || self.ctx.actions().run(self.ctx.clone(), "apps.launch", json!({ "name": "Pearl Wallet" })).await.is_ok()
            {
                return;
            }
        }
        #[cfg(windows)]
        if let Some(exe) = pearl_wallet_exe() {
            match tokio::process::Command::new("explorer.exe").arg(&exe).spawn() {
                Ok(_) => self.ctx.timeline().info("apps", "Launched Pearl Wallet"),
                Err(e) => tracing::warn!("Could not open Pearl Wallet ({}): {e}", exe.display()),
            }
        }
    }

    pub async fn reconcile(&self) {
        let _g = self.op.lock().await;
        if !self.st.lock().ready {
            return;
        }
        self.poll().await;
        let ops = self.decide();
        if ops.iter().any(|o| matches!(o, Op::Stop(_))) {
            self.publish();
        }
        self.execute(ops).await;
        self.finish_tick();
    }

    async fn poll(&self) {
        let now = now_ms();
        let (client, targets) = {
            let mut st = self.st.lock();
            let desired = st.p.desired.clone();
            let cfg = st.cfg.clone();
            let mut t = Vec::new();
            for (id, rt) in st.coins.iter_mut() {
                if rt.proc.is_some() || rt.external || desired.contains(*id) || now - rt.last_probe_ms >= 15_000 {
                    rt.last_probe_ms = now;
                    t.push((*id, cfg.coin(id).api_port));
                }
            }
            (st.client.clone(), t)
        };
        let results = futures::future::join_all(targets.into_iter().map(|(id, port)| {
            let c = client.clone();
            async move {
                let m = c.mining(port).await;
                let s = if m.is_some() { c.snapshot(port).await } else { None };
                (id, m, s)
            }
        }))
        .await;

        // Host signals (cheap) + process scan (every 15 s, only when configured).
        let (rules_cfg, scan_due, smi_due) = {
            let st = self.st.lock();
            let active = st.coins.values().any(|c| c.proc.is_some() || c.external);
            let smi_every = if active || self.ctx.hub().receiver_count() > 0 || st.gpu_guard.active() { 2_500 } else { 30_000 };
            (st.cfg.rules.clone(), now - st.last_proc_scan_ms >= 15_000, now - st.last_smi_ms >= smi_every)
        };
        let idle_s = crate::platform::idle_seconds();
        let on_ac = if rules_cfg.enabled { crate::platform::on_ac_power().await } else { None };
        let game = if rules_cfg.enabled && scan_due && !rules_cfg.pause_processes.is_empty() {
            Some(self.scan_processes(rules_cfg.pause_processes.clone()).await)
        } else {
            None
        };
        let smi = if smi_due { nvidia_smi().await } else { None };

        let mut st = self.st.lock();
        let mut adopted = Vec::new();
        for (id, m, s) in results {
            let def = coins::coin(id).unwrap();
            let rt = st.coins.get_mut(id).unwrap();
            match m {
                Some(m) => {
                    rt.api_ok_ms = now;
                    rt.sample = s.map(|s| bzminer::sample(&s, def));
                    if rt.proc.is_none() && !rt.external {
                        rt.external = true;
                        adopted.push((id, m.state == "mining"));
                    }
                    rt.api = Some(m);
                }
                None => {
                    rt.api = None;
                    rt.sample = None;
                    if rt.proc.is_none() {
                        rt.external = false;
                    }
                }
            }
        }
        for (id, mining) in adopted {
            let sym = coins::coin(id).unwrap().symbol;
            if mining && !st.p.desired.contains(id) {
                st.p.desired.insert(id.to_string());
            }
            self.ctx.timeline().info(
                "miner",
                format!("Found a {sym} BzMiner started outside AlwaysOn — monitoring it (stop the old `pearl` session to let the agent manage it)"),
            );
        }
        if let Some(g) = game {
            st.game = g;
            st.last_proc_scan_ms = now;
        }
        if smi_due {
            st.last_smi_ms = now;
        }
        st.rules.idle_s = idle_s;
        st.rules.on_ac = on_ac;
        self.update_hardware(&mut st, smi);
    }

    async fn scan_processes(&self, patterns: Vec<String>) -> Option<String> {
        let mut guard = self.sys.lock().take();
        let (sys, found) = tokio::task::spawn_blocking(move || {
            use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, RefreshKind, System};
            if guard.is_none() {
                guard = System::new_with_specifics(RefreshKind::nothing()).ok();
            }
            let found = guard.as_mut().and_then(|s| {
                s.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
                let names: Vec<String> = s.processes().values().map(|p| p.name().to_string_lossy().to_ascii_lowercase()).collect();
                rules::match_process(&patterns, names.iter().map(String::as_str))
            });
            (guard, found)
        })
        .await
        .unwrap_or((None, None));
        *self.sys.lock() = sys;
        found
    }

    fn update_hardware(&self, st: &mut State, smi: Option<SmiInfo>) {
        let sys = self.ctx.hub().latest("system");
        let sys_gpu = sys.as_ref().and_then(|s| s.get("gpu").and_then(Value::as_array).and_then(|a| a.first().cloned()));
        let bz_gpu = st.coins.values().filter_map(|c| c.sample.as_ref().and_then(|s| s.gpu.clone())).find(|g| g.temp_c.is_some() || g.power_w.is_some());
        let bz_cpu = st.coins.values().filter_map(|c| c.sample.as_ref().and_then(|s| s.cpu.clone())).find(|g| g.temp_c.is_some());
        let n = |v: &Option<Value>, k: &str| v.as_ref().and_then(|g| bzminer::num(g.get(k)));
        let mut g = GpuView { temp_limit_c: st.cfg.thermal.gpu_stop_c, ..Default::default() };
        if let Some(s) = &smi {
            g.name = s.name.clone();
            g.temp_c = s.temp_c;
            g.power_w = s.power_w;
            g.power_limit_w = s.power_limit_w;
            g.fan_pct = s.fan_pct;
            g.usage = s.usage;
            g.vram_used_mib = s.vram_used_mib;
            g.vram_total_mib = s.vram_total_mib;
            g.mem_temp_c = s.mem_temp_c;
            g.driver_version = s.driver_version.clone();
            g.power_limit_default_w = s.power_default_w;
            g.power_limit_min_w = s.power_min_w;
            g.power_limit_max_w = s.power_max_w;
        } else if smi.is_none() && st.gpu.name.is_some() && now_ms() - st.last_smi_ms < 10_000 {
            // keep the previous nvidia-smi reading between polls
            g = st.gpu.clone();
        }
        if let Some(b) = &bz_gpu {
            g.name = g.name.or(Some(b.name.trim().to_string()));
            g.temp_c = b.temp_c.or(g.temp_c);
            g.hotspot_c = b.hotspot_c;
            g.mem_temp_c = b.mem_temp_c.or(g.mem_temp_c);
            g.power_w = b.power_w.or(g.power_w);
            g.fan_pct = b.fan_pct.or(g.fan_pct);
            g.usage = b.util_pct.or(g.usage);
            g.core_mhz = b.core_mhz;
            g.mem_mhz = b.mem_mhz;
        }
        g.name = g.name.or_else(|| sys_gpu.as_ref().and_then(|x| bzminer::text(x.get("name"))));
        g.temp_c = g.temp_c.or_else(|| n(&sys_gpu, "temp_c"));
        g.power_w = g.power_w.or_else(|| n(&sys_gpu, "power_w"));
        g.power_limit_w = g.power_limit_w.or_else(|| n(&sys_gpu, "power_limit_w"));
        g.fan_pct = g.fan_pct.or_else(|| n(&sys_gpu, "fan_pct"));
        g.usage = g.usage.or_else(|| n(&sys_gpu, "usage"));
        // Sticky between nvidia-smi polls (they don't change while running).
        g.driver_version = g.driver_version.or_else(|| st.gpu.driver_version.clone());
        g.power_limit_default_w = g.power_limit_default_w.or(st.gpu.power_limit_default_w);
        g.power_limit_min_w = g.power_limit_min_w.or(st.gpu.power_limit_min_w);
        g.power_limit_max_w = g.power_limit_max_w.or(st.gpu.power_limit_max_w);
        st.gpu = g;
        st.cpu_temp = bz_cpu.and_then(|c| c.temp_c).or_else(|| sys.as_ref().and_then(|s| s.get("cpu").and_then(|c| bzminer::num(c.get("temp_c")))));
    }

    fn decide(&self) -> Vec<Op> {
        let now = now_ms();
        let mut events: Vec<(Level, String, Option<String>, bool)> = Vec::new();
        let mut ops = Vec::new();
        let mut st = self.st.lock();
        let cfg = st.cfg.clone();

        // Thermal guard
        let th = &cfg.thermal;
        let gl = Limits {
            reduce_c: th.gpu_reduce_c,
            stop_c: th.gpu_stop_c,
            sustain_ms: th.sustain_seconds as i64 * 1000,
            cooldown_ms: th.cooldown_seconds as i64 * 1000,
            resume_margin_c: th.resume_margin_c,
        };
        let cl = Limits { reduce_c: th.cpu_reduce_c, stop_c: th.cpu_stop_c, ..gl };
        if th.enabled {
            let any_gpu = st.coins.iter().any(|(id, c)| coins::coin(id).unwrap().device == Device::Gpu && (c.proc.is_some() || c.external));
            let any_cpu = st.coins.iter().any(|(id, c)| coins::coin(id).unwrap().device == Device::Cpu && (c.proc.is_some() || c.external));
            let (gt, ct) = (st.gpu.temp_c, st.cpu_temp);
            // Only drive the duty cycle while something mines on that device (or we're recovering).
            let ge = if any_gpu || st.gpu_guard.stopped { st.gpu_guard.update(gt, now, &gl) } else { None };
            let ce = if any_cpu || st.cpu_guard.stopped { st.cpu_guard.update(ct, now, &cl) } else { None };
            for (dev, ev) in [("GPU", ge), ("CPU", ce)] {
                match ev {
                    Some(thermal::Event::Cooling { level, temp }) => {
                        events.push((Level::Warning, format!("{dev} hot ({temp:.0}°C) — cooling level {level}"), None, false))
                    }
                    Some(thermal::Event::Cleared { temp }) => events.push((Level::Info, format!("{dev} back to normal ({temp:.0}°C)"), None, false)),
                    Some(thermal::Event::Stopped { temp }) => events.push((
                        Level::Error,
                        format!("Mining stopped: {dev} at {temp:.0}°C"),
                        Some(format!("Resumes after {}s below {:.0}°C", th.cooldown_seconds, if dev == "GPU" { gl.reduce_c } else { cl.reduce_c } - th.resume_margin_c)),
                        true,
                    )),
                    Some(thermal::Event::Recovered { .. }) => events.push((Level::Info, format!("{dev} cooled down — mining can resume"), None, false)),
                    None => {}
                }
            }
        } else {
            st.gpu_guard.reset();
            st.cpu_guard.reset();
        }

        // Rules
        let gpu_mining = st.coins.iter().any(|(id, c)| coins::coin(id).unwrap().device == Device::Gpu && c.api.as_ref().is_some_and(|a| a.state == "mining"));
        let inputs = rules::Inputs {
            now: Some(chrono::Local::now().naive_local()),
            idle_s: st.rules.idle_s,
            on_ac: st.rules.on_ac,
            game: st.game.clone(),
            gpu_busy_pct: if gpu_mining { None } else { st.gpu.usage },
        };
        let mut reason = rules::evaluate(&cfg.rules, &inputs);
        // "Mine Anyway" override: expires at its time or when its game exits.
        let game_gone = st.p.override_app.as_deref().is_some_and(|a| !st.game.as_deref().is_some_and(|g| crate::extras::same_app(g, a)));
        if game_gone || st.p.override_until_ms.is_some_and(|u| now >= u) {
            let what = st.p.override_app.take().map(|a| format!("{a} closed")).unwrap_or_else(|| "time's up".into());
            st.p.override_until_ms = None;
            st.last_save_ms = 0;
            events.push((Level::Info, format!("Mine Anyway ended — {what}"), None, false));
        }
        if st.p.override_until_ms.is_some() || st.p.override_app.is_some() {
            reason = None;
            st.hold = None;
            st.hold_clear_since = None;
        }
        st.rules.override_until_ms = st.p.override_until_ms;
        st.rules.override_until_app = st.p.override_app.clone();
        st.rules.enabled = cfg.rules.enabled;
        st.rules.schedule_active = rules::in_schedule(&cfg.rules.windows, inputs.now.unwrap());
        match reason {
            Some(r) => {
                st.hold_clear_since = None;
                if st.hold.as_deref() != Some(&r) {
                    if !st.p.desired.is_empty() {
                        events.push((Level::Info, format!("Mining paused: {r}"), None, false));
                    }
                    st.hold = Some(r);
                }
            }
            None if st.hold.is_some() => {
                let since = *st.hold_clear_since.get_or_insert(now);
                if now - since >= cfg.rules.resume_delay_seconds as i64 * 1000 {
                    st.hold = None;
                    st.hold_clear_since = None;
                    if !st.p.desired.is_empty() {
                        events.push((Level::Info, "Mining rules satisfied — resuming".into(), None, false));
                    }
                }
            }
            None => {}
        }
        st.rules.allowed = st.hold.is_none();
        st.rules.hold_reason = st.hold.clone();

        // Binary re-check every 5 min while it's missing.
        let binary_missing = st.binary_ok == Some(false);

        let rc = cfg.restart.clone();
        let disconnect_ms = rc.disconnect_seconds as i64 * 1000;
        let ids: Vec<&'static str> = st.coins.keys().copied().collect();
        for id in ids {
            let def = coins::coin(id).unwrap();
            let cc = cfg.coin(id);
            let guard = device_guard(&st, def.device);
            let (g_stopped, g_pause) = (guard.stopped, guard.wants_pause());
            let desired = st.p.desired.contains(id);
            let hold = st.hold.is_some();
            let user_paused = st.p.paused.contains(id);
            let err_line = self.last_error_line(id);
            let rt = st.coins.get_mut(id).unwrap();
            let should_run = cfg.enabled && desired && !hold && !g_stopped && !rt.failed && !binary_missing && !cc.wallet.trim().is_empty();
            let should_pause = user_paused || g_pause;

            // Hashrate history for drop detection
            if let Some(h) = rt.sample.as_ref().and_then(|s| s.hashrate).filter(|_| rt.api.as_ref().is_some_and(|a| a.state == "mining")) {
                rt.hashrates.push_back(h);
                while rt.hashrates.len() > 40 {
                    rt.hashrates.pop_front();
                }
                match hashrate_drop_stats(&rt.hashrates) {
                    Some((base, cur)) => {
                        rt.hashrate_drop = true;
                        if rt.drop_since_ms.is_none() {
                            rt.drop_since_ms = Some(now);
                            rt.drop_baseline = base;
                        }
                        rt.drop_pct = ((1.0 - cur / rt.drop_baseline.max(1e-9)) * 100.0).round().clamp(0.0, 100.0);
                    }
                    None => {
                        rt.hashrate_drop = false;
                        rt.drop_since_ms = None;
                    }
                }
            } else if rt.api.as_ref().is_none_or(|a| a.state != "mining") {
                rt.hashrates.clear();
                rt.hashrate_drop = false;
                rt.drop_since_ms = None;
            }

            // Process exited?
            if let Some(code) = rt.proc.as_ref().and_then(|p| p.exited()) {
                rt.proc = None;
                rt.api = None;
                rt.sample = None;
                if should_run && !rt.stopping {
                    rt.restarts += 1;
                    let why = err_line.clone().unwrap_or_else(|| format!("BzMiner exited (code {code})"));
                    rt.error = Some(why.clone());
                    if rt.restarts > rc.limit && !rt.recoverable {
                        rt.failed = true;
                        events.push((Level::Error, format!("{} miner failed after {} restarts", def.symbol, rc.limit), Some(why), true));
                    } else {
                        let delay = if rt.restarts > rc.limit { rc.max_seconds } else { (rc.base_seconds << (rt.restarts - 1).min(16)).min(rc.max_seconds) };
                        rt.next_retry_ms = Some(now + delay as i64 * 1000);
                        events.push((Level::Warning, format!("{} miner exited — retrying in {delay}s", def.symbol), Some(why), false));
                    }
                }
            }

            if rt.restart_pending {
                rt.restart_pending = false;
                if rt.proc.is_some() {
                    ops.push(Op::Stop(id));
                    continue;
                }
            }

            if let Some(p) = &rt.proc {
                if !should_run {
                    ops.push(Op::Stop(id));
                    continue;
                }
                let started = p.started_ms;
                match rt.api.clone() {
                    None => {
                        let last = rt.api_ok_ms.max(started);
                        let grace = if rt.api_ok_ms == 0 { STARTUP_GRACE_MS.max(disconnect_ms) } else { disconnect_ms };
                        if now - last > grace {
                            schedule_restart(rt, &rc, now, "BzMiner API not responding", false);
                            events.push((Level::Warning, format!("{} miner unresponsive — restarting", def.symbol), None, false));
                            ops.push(Op::Stop(id));
                            continue;
                        }
                    }
                    Some(api) => match api.state.as_str() {
                        "mining" => {
                            rt.api_stopped_since = None;
                            let connected = rt.sample.as_ref().and_then(|s| s.connected);
                            if connected == Some(false) {
                                let since = *rt.disconnected_since.get_or_insert(now);
                                rt.healthy_since = None;
                                if now - since > disconnect_ms {
                                    schedule_restart(rt, &rc, now, "pool disconnected", true);
                                    // Fail over between the primary and backup pool on each disconnect.
                                    let msg = match cc.backup() {
                                        Some(b) => {
                                            rt.use_backup = !rt.use_backup;
                                            let to = if rt.use_backup { b.to_string() } else { cc.pool.clone() };
                                            format!("{} pool disconnected — switching to {}", def.symbol, crate::config::pool_host(&to).unwrap_or(to.clone()))
                                        }
                                        None => format!("{} pool disconnected — restarting miner", def.symbol),
                                    };
                                    events.push((Level::Warning, msg, None, false));
                                    ops.push(Op::Stop(id));
                                    continue;
                                }
                            } else {
                                rt.disconnected_since = None;
                                let since = *rt.healthy_since.get_or_insert(now);
                                if now - since >= rc.healthy_reset_seconds as i64 * 1000 && rt.restarts > 0 {
                                    rt.restarts = 0;
                                    rt.recoverable = false;
                                    rt.error = None;
                                }
                            }
                            if should_pause {
                                ops.push(Op::Api(id, cc.api_port, "pause"));
                            }
                        }
                        "paused" => {
                            rt.api_stopped_since = None;
                            rt.healthy_since = None;
                            if !should_pause {
                                ops.push(Op::Api(id, cc.api_port, "start"));
                            }
                        }
                        _ => {
                            rt.healthy_since = None;
                            if !should_pause {
                                let since = *rt.api_stopped_since.get_or_insert(now);
                                if now - since > 20_000 {
                                    rt.api_stopped_since = Some(now);
                                    ops.push(Op::Api(id, cc.api_port, "start"));
                                }
                            }
                        }
                    },
                }
            } else if rt.external {
                if desired {
                    if let Some(api) = &rt.api {
                        let target = if !should_run && !rt.failed {
                            "stopped"
                        } else if should_pause {
                            "paused"
                        } else {
                            "mining"
                        };
                        let action = match (api.state.as_str(), target) {
                            ("mining", "paused") => Some("pause"),
                            ("mining" | "paused", "stopped") => Some("stop"),
                            ("paused" | "stopped", "mining") if api.available => Some("start"),
                            _ => None,
                        };
                        if let Some(a) = action {
                            ops.push(Op::Api(id, cc.api_port, a));
                        }
                    }
                }
            } else if should_run {
                if rt.next_retry_ms.is_some_and(|t| t > now) {
                    // waiting for backoff
                } else {
                    rt.next_retry_ms = None;
                    ops.push(Op::Spawn(id));
                }
            }
        }
        drop(st);
        for (lv, title, body, toast) in events {
            self.notify(lv, &title, body, toast);
        }
        ops
    }

    async fn execute(&self, ops: Vec<Op>) {
        let mut stops = Vec::new();
        for op in ops {
            match op {
                Op::Stop(id) => {
                    let p = {
                        let mut st = self.st.lock();
                        let rt = st.coins.get_mut(id).unwrap();
                        rt.stopping = true;
                        rt.proc.take()
                    };
                    stops.push(self.stop_proc(id, p));
                }
                Op::Api(id, port, action) => {
                    if action == "start" {
                        if !self.ready_to_start(id).await {
                            continue;
                        }
                        self.ensure_pearl_wallet_open(id).await;
                    }
                    let client = self.st.lock().client.clone();
                    if !client.action(port, action).await {
                        tracing::debug!("miner {id}: API {action} failed");
                    }
                }
                Op::Spawn(id) => {
                    if self.ready_to_start(id).await {
                        self.ensure_pearl_wallet_open(id).await;
                        self.spawn_coin(id);
                    }
                }
            }
        }
        futures::future::join_all(stops).await;
    }

    async fn stop_proc(&self, id: &'static str, p: Option<Proc>) {
        let ctx = self.ctx.clone();
        // An adopted (taken-over) BzMiner lacks our cwd marker: kill it by pid.
        if let Some(pid) = p.as_ref().filter(|p| p.adopted).and_then(|p| p.pid()) {
            proc::kill_pid(&ctx, pid).await;
        }
        let n = proc::sweep(&ctx, Some(id)).await;
        if let Some(mut p) = p {
            if p.wait_exit(Duration::from_secs(3)).await.is_none() {
                p.kill_local();
                p.wait_exit(Duration::from_secs(3)).await;
            }
        }
        tracing::info!("miner {id}: stopped ({n} linux process(es))");
        let mut st = self.st.lock();
        let rt = st.coins.get_mut(id).unwrap();
        rt.stopping = false;
        rt.api = None;
        rt.sample = None;
        rt.mining_since = None;
    }

    fn spawn_coin(&self, id: &'static str) {
        let def = coins::coin(id).unwrap();
        let (cfg, wallets) = {
            let st = self.st.lock();
            (st.cfg.clone(), st.cfg.wallets())
        };
        let mut cc = cfg.coin(id);
        {
            let st = self.st.lock();
            if st.coins[id].use_backup {
                if let Some(b) = cc.backup() {
                    cc.pool = b.to_string();
                }
            }
            if let Some((_, i)) = st.bench_intensity.filter(|(c, _)| *c == id) {
                cc.gpu_intensity = i;
            }
        }
        let threads = if cc.cpu_threads > 0 {
            cc.cpu_threads
        } else {
            let logical = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
            let physical = sysinfo::System::physical_core_count().unwrap_or(0);
            bzminer::randomx_threads(logical, physical, cc.cpu_reserve_threads)
        };
        let args = bzminer::launch_args(def, &cc, threads);
        let me = crate::global();
        let sink: proc::LineSink = Arc::new(move |stream: &str, line: &str| {
            let mut l = line.to_string();
            for w in &wallets {
                if l.contains(w.as_str()) {
                    l = l.replace(w.as_str(), "<wallet>");
                }
            }
            if let Some(m) = &me {
                m.push_log(id, stream, &l);
            }
        });
        match proc::spawn(&self.ctx, id, &cfg.bzminer_path, &args, sink) {
            Ok(p) => {
                let mut st = self.st.lock();
                let rt = st.coins.get_mut(id).unwrap();
                rt.proc = Some(p);
                rt.external = false;
                rt.api_ok_ms = 0;
                rt.healthy_since = None;
                rt.disconnected_since = None;
                rt.api_stopped_since = None;
                let attempt = rt.restarts;
                drop(st);
                let msg = if attempt == 0 { format!("Started {} miner", def.symbol) } else { format!("Restarted {} miner (attempt {attempt})", def.symbol) };
                self.ctx.timeline().info("miner", msg);
            }
            Err(e) => {
                let mut st = self.st.lock();
                let rc = st.cfg.restart.clone();
                let rt = st.coins.get_mut(id).unwrap();
                schedule_restart(rt, &rc, now_ms(), &format!("could not launch BzMiner: {e}"), false);
                if rt.restarts > rc.limit {
                    rt.failed = true;
                }
            }
        }
    }

    fn finish_tick(&self) {
        let now = now_ms();
        let mut hooks: Option<Option<crate::config::ActionHook>> = None;
        let save;
        {
            let mut st = self.st.lock();
            let dt = if st.last_tick_ms > 0 { ((now - st.last_tick_ms) as f64 / 1000.0).clamp(0.0, 10.0) } else { 0.0 };
            st.last_tick_ms = now;
            let binary_missing = st.binary_ok == Some(false);
            let hold = st.hold.is_some();
            let desired = st.p.desired.clone();
            let (gg, cg) = (st.gpu_guard.clone(), st.cpu_guard.clone());
            for (id, rt) in st.coins.iter_mut() {
                let def = coins::coin(id).unwrap();
                let guard = if def.device == Device::Gpu { &gg } else { &cg };
                let want = desired.contains(*id);
                rt.state = coin_state(rt, want, hold, guard, binary_missing);
                if rt.state == "mining" {
                    rt.mining_since.get_or_insert(now);
                } else {
                    rt.mining_since = None;
                }
            }
            let mining = st.coins.values().any(|c| c.state == "mining");
            if mining {
                st.p.total_mining_seconds += dt;
            }
            let active = st.coins.values().any(|c| c.proc.is_some() || (c.external && c.api.as_ref().is_some_and(|a| a.state == "mining")));
            let gpu_active = st.coins.iter().any(|(id, c)| {
                coins::coin(id).is_some_and(|d| d.device == Device::Gpu)
                    && (c.proc.is_some()
                        || (c.external && c.api.as_ref().is_some_and(|a| a.state == "mining"))
                        || (desired.contains(*id) && !c.stopping && !c.failed && !hold && !gg.stopped && !st.p.paused.contains(*id)))
            });
            if active && !st.was_active {
                if st.p.session_started_ms.is_none() {
                    st.p.session_started_ms = Some(now);
                    st.p.session_baseline = st.p.accounts.iter().map(|(k, a)| (k.clone(), a.total)).collect();
                }
                hooks = Some(st.cfg.on_start_action.clone());
            } else if !active && st.was_active {
                hooks = Some(st.cfg.on_stop_action.clone());
            }
            if !active && desired.is_empty() {
                st.p.session_started_ms = None;
            }
            st.was_active = active;
            // Keep fans maxed whenever GPU mining is active; restore normal mode once stopped.
            if gpu_active {
                crate::asus_fans::ensure_mining();
            } else {
                crate::asus_fans::ensure_normal();
            }
            // Day baseline for "today" earnings
            let today = local_date();
            if st.p.day.as_ref().is_none_or(|d| d.date != today) {
                let totals = st.p.accounts.iter().map(|(k, a)| (k.clone(), a.total)).collect();
                st.p.day = Some(DayBaseline { date: today, totals });
            }
            save = now - st.last_save_ms >= 30_000;
        }
        if let Some(Some(h)) = hooks {
            if !h.id.is_empty() {
                let ctx = self.ctx.clone();
                tokio::spawn(async move {
                    if let Err(e) = ctx.actions().run(ctx.clone(), &h.id, Value::Object(h.args.clone())).await {
                        ctx.timeline().warn("miner", format!("Miner hook {} failed: {e}", h.id));
                    }
                });
            }
        }
        crate::switch::tick(self, now);
        if save {
            self.save_state();
        }
        self.record_history(now);
        self.publish();
    }

    fn record_history(&self, now: i64) {
        let point = {
            let mut st = self.st.lock();
            let active = st.coins.values().any(|c| c.state == "mining");
            let every = if active { 30_000 } else { 300_000 };
            if now - st.last_hist_ms < every {
                return;
            }
            st.last_hist_ms = now;
            let e = earnings(&st);
            let mut p = Point {
                ts: now,
                gpu_temp_c: st.gpu.temp_c,
                cpu_temp_c: st.cpu_temp,
                power_w: e.power_w,
                est_daily_usd: Some(e.est_daily),
                net_daily_usd: Some(e.net_daily),
                unpaid_usd: e.unpaid_usd,
                ..Default::default()
            };
            for (id, c) in &st.coins {
                if c.state == "mining" {
                    if let Some(s) = &c.sample {
                        p.hashrate.insert(id.to_string(), s.hashrate.unwrap_or(0.0));
                        p.accepted.insert(id.to_string(), s.accepted as f64);
                    }
                }
            }
            for (id, a) in &st.p.accounts {
                p.earned.insert(id.clone(), (a.total * 1e8).round() / 1e8);
            }
            p
        };
        self.hist.lock().record(point);
    }

    pub fn publish(&self) {
        let s = self.status();
        self.ctx.hub().publish("miner", s);
    }

    pub fn tick_interval(&self) -> Duration {
        let st = self.st.lock();
        if st.gpu_guard.active() || st.cpu_guard.active() || st.coins.values().any(|c| c.stopping || (c.proc.is_some() && c.api_ok_ms == 0)) {
            Duration::from_secs(1)
        } else {
            Duration::from_secs(3)
        }
    }

    // ---------- market / pool ----------

    pub async fn refresh_market(&self, force: bool) {
        let now = now_ms();
        let (cfg, market, accounts_ms, active, wanted) = {
            let st = self.st.lock();
            let active: BTreeSet<String> = st
                .coins
                .iter()
                .filter(|(id, c)| c.proc.is_some() || c.external || st.p.desired.contains(**id))
                .map(|(id, _)| id.to_string())
                .collect();
            let wanted: Vec<&'static str> = coins::ids().filter(|id| !st.cfg.coin(id).wallet.is_empty()).collect();
            (st.cfg.clone(), st.p.market.clone(), st.p.accounts_ms.clone(), active, wanted)
        };
        if wanted.is_empty() {
            return;
        }
        let watching = self.ctx.hub().receiver_count() > 0;
        let market_every = cfg.market_refresh_seconds.max(60) as i64 * 1000;
        let stale_ok = |last: i64, every: i64, is_active: bool| {
            let every = if is_active || watching { every } else { every.max(15 * 60_000) };
            force || now - last >= every
        };
        // Prices
        if stale_ok(market.prices_ms, market_every, !active.is_empty()) {
            let ids = wanted.iter().map(|c| coins::coin(c).unwrap().coingecko_id).collect::<Vec<_>>().join(",");
            let url = format!("https://api.coingecko.com/api/v3/simple/price?ids={ids}&vs_currencies=usd");
            match self.get_json(&url).await {
                Ok(v) => {
                    let mut st = self.st.lock();
                    for c in &wanted {
                        if let Some(p) = pool::parse_price(&v, coins::coin(c).unwrap().coingecko_id) {
                            st.p.market.prices.insert(c.to_string(), p);
                        }
                    }
                    st.p.market.prices_ms = now;
                    st.market_error = None;
                }
                Err(e) => self.st.lock().market_error = Some(format!("prices: {e}")),
            }
        }
        for id in &wanted {
            let def = coins::coin(id).unwrap();
            let cc = cfg.coin(id);
            let Some(api) = pool::herominers_api(def, &cc.pool) else { continue };
            let is_active = active.contains(*id);
            let net_last = market.network_ms.get(*id).copied().unwrap_or(0);
            if stale_ok(net_last, market_every, is_active) {
                match self.get_json(&format!("{api}/stats")).await {
                    Ok(v) => {
                        if let Some(n) = pool::parse_network(&v, def) {
                            let mut st = self.st.lock();
                            st.p.market.network.insert(id.to_string(), n);
                            st.p.market.network_ms.insert(id.to_string(), now);
                        }
                    }
                    Err(e) => {
                        self.st.lock().account_errors.insert(id.to_string(), format!("pool stats: {e}"));
                    }
                }
            }
            let acct_last = accounts_ms.get(*id).copied().unwrap_or(0);
            if stale_ok(acct_last, cfg.pool_refresh_seconds.max(30) as i64 * 1000, is_active) {
                let url = format!("{api}/stats_address?address={}&longpoll=false", cc.wallet);
                match self.get_json(&url).await {
                    Ok(v) => match pool::parse_account(&v, def) {
                        Some(acct) => self.apply_account(id, acct, now),
                        None => {
                            self.st.lock().account_errors.insert(id.to_string(), "unexpected pool response".into());
                        }
                    },
                    Err(e) => {
                        self.st.lock().account_errors.insert(id.to_string(), format!("pool account: {e}"));
                    }
                }
            }
        }
    }

    fn apply_account(&self, id: &str, acct: Account, now: i64) {
        let def = coins::coin(id).unwrap();
        let mut events = Vec::new();
        {
            let mut st = self.st.lock();
            st.account_errors.remove(id);
            let last = st.p.last_payment_ts.get(id).copied();
            let price = st.p.market.prices.get(id).copied();
            for pmt in pool::new_payments(&acct, last) {
                let usd = price.map(|p| format!(" (${:.2})", pmt.amount * p)).unwrap_or_default();
                events.push(format!("Received {:.4} {}{usd} payout", pmt.amount, def.symbol));
            }
            if let Some(newest) = acct.payments.first() {
                st.p.last_payment_ts.insert(id.to_string(), newest.ts.max(last.unwrap_or(0)));
            } else if last.is_none() {
                st.p.last_payment_ts.insert(id.to_string(), 0);
            }
            // Record the price at receipt time for payouts seen within 6 h of being made.
            if let Some(p) = price {
                for pmt in acct.payments.iter().filter(|x| x.ts * 1000 >= now - 6 * 3_600_000) {
                    st.p.payment_prices.entry(format!("{id}:{}", pmt.tx)).or_insert(p);
                }
            }
            let keep: BTreeSet<String> = acct.payments.iter().map(|x| format!("{id}:{}", x.tx)).collect();
            let prefix = format!("{id}:");
            st.p.payment_prices.retain(|k, _| !k.starts_with(&prefix) || keep.contains(k));
            if st.p.session_started_ms.is_some() && !st.p.session_baseline.contains_key(id) {
                st.p.session_baseline.insert(id.to_string(), acct.total);
            }
            if let Some(d) = st.p.day.as_mut() {
                d.totals.entry(id.to_string()).or_insert(acct.total);
            }
            st.p.accounts.insert(id.to_string(), acct);
            st.p.accounts_ms.insert(id.to_string(), now);
        }
        for e in events {
            self.notify(Level::Success, &e, None, true);
        }
    }

    async fn get_json(&self, url: &str) -> anyhow::Result<Value> {
        let r = self.web.get(url).send().await.map_err(|e| anyhow::anyhow!("{}", short_err(&e)))?;
        if !r.status().is_success() {
            anyhow::bail!("HTTP {}", r.status());
        }
        Ok(r.json().await?)
    }

    // ---------- views ----------

    pub fn status(&self) -> Value {
        let st = self.st.lock();
        status_json(&st)
    }

    pub fn earnings_report(&self) -> Value {
        let st = self.st.lock();
        let mut out = Vec::new();
        for def in coins::COINS {
            let cc = st.cfg.coin(def.id);
            let price = st.p.market.prices.get(def.id).copied();
            let acct = st.p.accounts.get(def.id);
            let usd = |x: f64| price.map(|p| x * p);
            let mut account = serde_json::to_value(acct).unwrap_or(Value::Null);
            if let Some(pays) = account.get_mut("payments").and_then(Value::as_array_mut) {
                for p in pays {
                    let tx = p.get("tx").and_then(Value::as_str).unwrap_or_default();
                    let at = st.p.payment_prices.get(&format!("{}:{tx}", def.id)).copied();
                    let amount = p.get("amount").and_then(Value::as_f64).unwrap_or(0.0);
                    p["price_usd"] = json!(at);
                    p["usd"] = json!(at.map(|x| x * amount));
                }
            }
            out.push(json!({
                "id": def.id,
                "symbol": def.symbol,
                "name": def.name,
                "wallet_configured": !cc.wallet.is_empty(),
                "pool": crate::config::pool_host(&cc.pool),
                "pool_api": pool::herominers_api(def, &cc.pool),
                "price_usd": price,
                "network": st.p.market.network.get(def.id),
                "account": account,
                "balance_usd": acct.and_then(|a| usd(a.balance)),
                "paid_usd": acct.and_then(|a| usd(a.paid)),
                "total_usd": acct.and_then(|a| usd(a.total)),
                "fetched_ms": st.p.accounts_ms.get(def.id),
                "error": st.account_errors.get(def.id),
            }));
        }
        json!({ "coins": out, "price_updated_ms": st.p.market.prices_ms, "market_error": st.market_error })
    }

    pub fn compat_status(&self) -> Value {
        let st = self.st.lock();
        let s = status_json(&st);
        let prl_price = st.p.market.prices.get("prl").copied();
        let acct = st.p.accounts.get("prl");
        let session = acct.and_then(|a| st.p.session_baseline.get("prl").map(|b| (a.total - b).max(0.0)));
        let val = |x: Option<f64>| json!({ "prl": x.map(|v| format!("{v:.8}")), "usd": x.and_then(|v| prl_price.map(|p| v * p)) });
        let coins: Vec<Value> = st
            .coins
            .iter()
            .filter(|(id, c)| c.proc.is_some() || c.external || st.p.desired.contains(**id))
            .map(|(id, c)| {
                let def = coins::coin(id).unwrap();
                json!({
                    "ticker": def.symbol,
                    "state": c.state,
                    "hashrate": coins::rate_text(def, c.sample.as_ref().and_then(|s| s.hashrate).filter(|_| c.state == "mining")),
                    "accepted": c.sample.as_ref().map(|s| s.accepted),
                    "rejected": c.sample.as_ref().map(|s| s.rejected),
                    "connected": c.sample.as_ref().and_then(|s| s.connected),
                })
            })
            .collect();
        json!({
            "state": s["state"],
            "message": s["message"],
            "uptime_s": s["uptime_s"],
            "total_mining_seconds": s["total_mining_seconds"],
            "earnings": {
                "session": val(session),
                "lifetime": val(acct.map(|a| a.total)),
                "unpaid": val(acct.map(|a| a.balance)),
                "session_active": !matches!(s["state"].as_str(), Some("stopped" | "failed")),
                "price_usd": prl_price,
                "pool_updated": st.p.accounts_ms.get("prl").map(|m| *m as f64 / 1000.0),
                "price_updated": (st.p.market.prices_ms > 0).then(|| st.p.market.prices_ms as f64 / 1000.0),
            },
            "gpu": {
                "gpu": st.gpu.name, "gpu_c": st.gpu.temp_c, "gpu_w": st.gpu.power_w, "gpu_util_pct": st.gpu.usage,
                "vram_used_mib": st.gpu.vram_used_mib, "vram_total_mib": st.gpu.vram_total_mib,
                "gpu_power_limit_w": st.gpu.power_limit_w, "temperature_limit_c": st.cfg.thermal.gpu_stop_c,
            },
            "coins": coins,
            "can_start": s["can_start"],
            "can_stop": s["can_stop"],
        })
    }
}

fn short_err(e: &reqwest::Error) -> String {
    let mut s = e.to_string();
    let mut src = std::error::Error::source(e);
    while let Some(inner) = src {
        s = inner.to_string();
        src = inner.source();
    }
    s.chars().take(200).collect()
}

fn schedule_restart(rt: &mut CoinRt, rc: &crate::config::RestartConfig, now: i64, why: &str, recoverable: bool) {
    rt.restarts += 1;
    rt.recoverable = recoverable;
    rt.error = Some(why.to_string());
    let delay = if rt.restarts > rc.limit { rc.max_seconds } else { (rc.base_seconds << (rt.restarts - 1).min(16)).min(rc.max_seconds) };
    rt.next_retry_ms = Some(now + delay as i64 * 1000);
    rt.healthy_since = None;
    rt.disconnected_since = None;
}

fn coin_state(rt: &CoinRt, desired: bool, hold: bool, guard: &Guard, binary_missing: bool) -> &'static str {
    if rt.stopping {
        return "stopping";
    }
    if rt.failed {
        return "failed";
    }
    if rt.proc.is_some() || rt.external {
        return match rt.api.as_ref().map(|a| a.state.as_str()) {
            Some("mining") => "mining",
            Some("paused") => {
                if guard.wants_pause() {
                    "cooling"
                } else {
                    "paused"
                }
            }
            Some(_) if rt.proc.is_some() => "starting",
            Some(_) => "stopped",
            None => "starting",
        };
    }
    if !desired {
        return "stopped";
    }
    if binary_missing {
        "unavailable"
    } else if guard.stopped {
        "cooling"
    } else if hold {
        "paused"
    } else if rt.next_retry_ms.is_some() {
        "retrying"
    } else {
        "starting"
    }
}

pub struct Earn {
    pub est_daily: f64,
    pub electricity_daily: f64,
    pub net_daily: f64,
    pub power_w: Option<f64>,
    pub unpaid_usd: Option<f64>,
    pub by_coin: BTreeMap<String, Value>,
    pub session_usd: Option<f64>,
    pub today_usd: Option<f64>,
    pub lifetime_usd: Option<f64>,
}

fn add(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    match (a, b) {
        (Some(x), Some(y)) => Some(x + y),
        (x, None) => x,
        (None, y) => y,
    }
}

pub fn earnings(st: &State) -> Earn {
    let mut e = Earn {
        est_daily: 0.0,
        electricity_daily: 0.0,
        net_daily: 0.0,
        power_w: None,
        unpaid_usd: None,
        by_coin: BTreeMap::new(),
        session_usd: None,
        today_usd: None,
        lifetime_usd: None,
    };
    let mut gpu_power_counted = false;
    for def in coins::COINS {
        let rt = &st.coins[def.id];
        let price = st.p.market.prices.get(def.id).copied();
        let acct = st.p.accounts.get(def.id);
        let mining = rt.state == "mining";
        let rate = rt.sample.as_ref().and_then(|s| s.hashrate).filter(|_| mining);
        let fee = st.dev_fees.get(def.algo).copied().unwrap_or(def.default_dev_fee);
        let est = match (rate, st.p.market.network.get(def.id), price) {
            (Some(r), Some(n), Some(p)) => Some(pool::income(r, n, p, fee)),
            _ => None,
        };
        let mut power = rt.sample.as_ref().and_then(|s| s.power_w).filter(|_| mining);
        if mining && power.is_none() && def.device == Device::Gpu && !gpu_power_counted {
            power = st.gpu.power_w;
        }
        if def.device == Device::Gpu && power.is_some() {
            gpu_power_counted = true;
        }
        let session = acct.and_then(|a| st.p.session_baseline.get(def.id).map(|b| (a.total - b).max(0.0))).filter(|_| st.p.session_started_ms.is_some());
        let today = acct.and_then(|a| st.p.day.as_ref().and_then(|d| d.totals.get(def.id)).map(|b| (a.total - b).max(0.0)));
        let usd = |x: Option<f64>| x.and_then(|v| price.map(|p| v * p));
        e.est_daily += est.unwrap_or(0.0);
        e.power_w = add(e.power_w, power);
        e.unpaid_usd = add(e.unpaid_usd, usd(acct.map(|a| a.balance)));
        e.session_usd = add(e.session_usd, usd(session));
        e.today_usd = add(e.today_usd, usd(today));
        e.lifetime_usd = add(e.lifetime_usd, usd(acct.map(|a| a.total)));
        if acct.is_some() || est.is_some() || mining {
            e.by_coin.insert(
                def.id.to_string(),
                json!({
                    "session": session, "session_usd": usd(session),
                    "today": today, "today_usd": usd(today),
                    "unpaid": acct.map(|a| a.balance), "unpaid_usd": usd(acct.map(|a| a.balance)),
                    "lifetime": acct.map(|a| a.total), "lifetime_usd": usd(acct.map(|a| a.total)),
                    "paid": acct.map(|a| a.paid),
                    "price_usd": price,
                    "est_daily_usd": est,
                    "min_payout": st.p.market.network.get(def.id).and_then(|n| n.min_payout),
                }),
            );
        }
    }
    if let Some(p) = e.power_w.as_mut() {
        *p += st.cfg.extra_watts;
    }
    // Per-day projection of round-the-clock mining: 24 h average of the time-of-use rates.
    e.electricity_daily = pool::electricity_per_day(e.power_w.unwrap_or(0.0), crate::tou::average(&st.cfg.tou_rates, st.cfg.electricity_usd_per_kwh));
    e.net_daily = e.est_daily - e.electricity_daily;
    e
}

fn thermal_view(g: &Guard, sensor: &'static str, lim: Limits) -> ThermalView {
    let message = match g.state() {
        "stopped" => Some(format!("{} too hot — stopped until it cools below {:.0}°C", sensor.to_uppercase(), lim.reduce_c - lim.resume_margin_c)),
        "cooling" => Some(format!("{} hot — paused to cool (level {})", sensor.to_uppercase(), g.level())),
        "reducing" => Some(format!("{} warm — running a reduced duty cycle (level {})", sensor.to_uppercase(), g.level())),
        _ => None,
    };
    ThermalView {
        state: g.state(),
        sensor,
        level: g.level(),
        temp_c: g.last_temp,
        reduce_c: lim.reduce_c,
        stop_c: lim.stop_c,
        until_ms: g.until_ms(&lim),
        message,
    }
}

pub fn status_json(st: &State) -> Value {
    let now = now_ms();
    let cfg = &st.cfg;
    let th = &cfg.thermal;
    let gl = Limits {
        reduce_c: th.gpu_reduce_c,
        stop_c: th.gpu_stop_c,
        sustain_ms: th.sustain_seconds as i64 * 1000,
        cooldown_ms: th.cooldown_seconds as i64 * 1000,
        resume_margin_c: th.resume_margin_c,
    };
    let cl = Limits { reduce_c: th.cpu_reduce_c, stop_c: th.cpu_stop_c, ..gl };
    let gv = thermal_view(&st.gpu_guard, "gpu", gl);
    let cv = thermal_view(&st.cpu_guard, "cpu", cl);
    let rank = |s: &str| match s {
        "stopped" => 3,
        "cooling" => 2,
        "reducing" => 1,
        _ => 0,
    };
    let worst = if rank(cv.state) > rank(gv.state) { &cv } else { &gv };
    let e = earnings(st);

    let mut coins_out = Vec::new();
    let mut agg = Vec::new();
    for def in coins::COINS {
        let rt = &st.coins[def.id];
        let cc = cfg.coin(def.id);
        let s = rt.sample.as_ref();
        let mining = rt.state == "mining";
        let rate = s.and_then(|s| s.hashrate).filter(|_| mining);
        let power = s.and_then(|s| s.power_w);
        let ec = e.by_coin.get(def.id);
        agg.push((rt.state, s.and_then(|s| s.connected)));
        coins_out.push(json!({
            "id": def.id,
            "symbol": def.symbol,
            "name": def.name,
            "algo": def.algo,
            "device": def.device.as_str(),
            "state": rt.state,
            "running": rt.proc.is_some() || (rt.external && rt.api.is_some()),
            "external": rt.external,
            "pid": rt.proc.as_ref().and_then(|p| p.pid()),
            "desired": st.p.desired.contains(def.id),
            "paused": st.p.paused.contains(def.id),
            "enabled": cc.enabled,
            "wallet_configured": !cc.wallet.is_empty(),
            "hashrate": rate,
            "hashrate_unit": "H/s",
            "hashrate_text": coins::rate_text(def, rate),
            "display_unit": def.unit,
            "accepted": s.map(|s| s.accepted),
            "rejected": s.map(|s| s.rejected),
            "stale": s.map(|s| s.stale),
            "pool": crate::config::pool_host(&cc.pool),
            "pool_url": s.and_then(|s| s.pool_url.clone()).unwrap_or(cc.pool.clone()),
            "backup_pool": cc.backup_pool,
            "on_backup_pool": rt.use_backup,
            "connected": s.and_then(|s| s.connected),
            "latency_ms": s.and_then(|s| s.latency_ms),
            "worker": cc.worker,
            "api_port": cc.api_port,
            "power_w": power,
            "temp_c": s.and_then(|s| s.temp_c),
            "efficiency": match (rate, power) { (Some(r), Some(p)) if p > 0.0 => Some(r / p), _ => None },
            "efficiency_text": match (rate, power) { (Some(r), Some(p)) if p > 0.0 => Some(coins::si(r / p, "H/W")), _ => None },
            "uptime_s": rt.mining_since.map(|m| (now - m) / 1000).or(s.and_then(|s| s.uptime_s).map(|u| u as i64)).filter(|_| rt.proc.is_some() || rt.external),
            "restarts": rt.restarts,
            "next_retry_ms": rt.next_retry_ms,
            "error": rt.error,
            "hashrate_drop": rt.hashrate_drop,
            "hashrate_drop_info": rt.drop_since_ms.map(|s| json!({ "since_ms": s, "baseline": rt.drop_baseline, "pct": rt.drop_pct })),
            "price_usd": st.p.market.prices.get(def.id),
            "est_daily_usd": ec.and_then(|c| c.get("est_daily_usd").cloned()),
            "earnings": ec.map(|c| json!({
                "session": c["session"], "today": c["today"], "unpaid": c["unpaid"], "lifetime": c["lifetime"],
                "session_usd": c["session_usd"], "today_usd": c["today_usd"], "unpaid_usd": c["unpaid_usd"],
            })),
        }));
    }
    let stopping = st.coins.values().any(|c| c.stopping);
    let vpn_start = st.vpn_start.as_ref().filter(|_| !st.p.desired.is_empty() && st.hold.is_none());
    let state = if crate::platform::SUPPORTED && (!st.ready || vpn_start.is_some_and(|(retry, _)| *retry == 0)) {
        "starting"
    } else if !crate::platform::SUPPORTED {
        "unavailable"
    } else {
        aggregate(&agg, stopping)
    };
    let message: Option<String> = if !crate::platform::SUPPORTED {
        Some("Mining is supported on Windows (via WSL) and Linux".into())
    } else if st.binary_ok == Some(false) {
        Some(format!("BzMiner not found at {}", cfg.bzminer_path))
    } else if !cfg.enabled {
        Some("Miner disabled in settings".into())
    } else if worst.state != "normal" {
        worst.message.clone()
    } else if let Some(h) = st.hold.as_ref().filter(|_| !st.p.desired.is_empty()) {
        Some(format!("Paused: {h}"))
    } else if st.coins.values().any(|c| c.external) {
        st.coins.values().find_map(|c| c.error.clone()).or(Some("Monitoring a BzMiner started outside AlwaysOn".into()))
    } else {
        st.coins.values().find_map(|c| c.error.clone())
    };
    let any_wallet = coins::ids().any(|id| !cfg.coin(id).wallet.is_empty());
    let can_start = crate::platform::SUPPORTED && cfg.enabled && any_wallet && st.binary_ok != Some(false) && matches!(state, "stopped" | "paused" | "failed" | "unavailable");
    let can_stop = !st.p.desired.is_empty() || st.coins.values().any(|c| c.proc.is_some() || (c.external && c.api.as_ref().is_some_and(|a| a.state != "stopped")));
    let uptime = st
        .coins
        .values()
        .filter_map(|c| c.mining_since)
        .min()
        .map(|m| (now - m) / 1000)
        .or_else(|| st.p.session_started_ms.filter(|_| state != "stopped").map(|m| (now - m) / 1000));
    let prices: BTreeMap<&String, &f64> = st.p.market.prices.iter().filter(|(id, _)| id.as_str() == "prl").collect();
    let unpaid: BTreeMap<&String, f64> = st.p.accounts.iter().filter(|(id, _)| id.as_str() == "prl").map(|(k, a)| (k, a.balance)).collect();
    let session: BTreeMap<&str, Value> = e.by_coin.iter().map(|(k, v)| (k.as_str(), v["session"].clone())).collect();
    let today: BTreeMap<&str, Value> = e.by_coin.iter().map(|(k, v)| (k.as_str(), v["today"].clone())).collect();
    json!({
        "state": state,
        "message": message,
        "vpn_start_message": vpn_start.map(|(_, message)| message),
        "coins": coins_out,
        "gpu": st.gpu,
        "cpu": { "temp_c": st.cpu_temp, "temp_limit_c": th.cpu_stop_c },
        "power_w": e.power_w,
        "earnings": {
            "session": session,
            "session_usd": e.session_usd,
            "today": today,
            "today_usd": e.today_usd,
            "unpaid": unpaid,
            "unpaid_usd": e.unpaid_usd,
            "lifetime_usd": e.lifetime_usd,
            "price_usd": prices,
            "daily_usd_estimate": e.est_daily,
            "electricity_daily_usd": e.electricity_daily,
            "net_daily_usd": e.net_daily,
            "electricity_usd_per_kwh": cfg.electricity_usd_per_kwh,
            "electricity_rate_now_usd_per_kwh": crate::tou::rate_now(&cfg.tou_rates, cfg.electricity_usd_per_kwh),
            "electricity_rate_avg_usd_per_kwh": crate::tou::average(&cfg.tou_rates, cfg.electricity_usd_per_kwh),
            "by_coin": e.by_coin,
            "pool_updated_ms": st.p.accounts_ms.values().max(),
            "price_updated_ms": (st.p.market.prices_ms > 0).then_some(st.p.market.prices_ms),
            "error": st.market_error.clone().or_else(|| st.account_errors.values().next().cloned()),
        },
        "uptime_s": uptime,
        "session_started_ms": st.p.session_started_ms,
        "total_mining_seconds": st.p.total_mining_seconds.round() as i64,
        "can_start": can_start,
        "can_stop": can_stop,
        "thermal": worst,
        "thermal_gpu": gv,
        "thermal_cpu": cv,
        "rules": st.rules,
        "gpu_oc": crate::gpu::status(st),
        "auto_switch": {
            "enabled": cfg.auto_switch,
            "min_gain_usd": cfg.auto_switch_min_gain_usd,
            "idle": st.p.auto_idle,
            "last": st.p.switches.back(),
        },
        "binary_ok": st.binary_ok,
        "legacy": {
            "imported": cfg.legacy.imported,
            "imported_ms": st.p.legacy_import.as_ref().map(|l| l.imported_ms),
            "mining_seconds": st.p.legacy_import.as_ref().and_then(|l| l.mining_seconds),
            "history_points": st.p.legacy_import.as_ref().map(|l| l.history_points),
            "fields": st.p.legacy_import.as_ref().map(|l| l.fields),
            "coins": st.p.legacy_import.as_ref().map(|l| l.coins.clone()),
        },
        "updated_ms": now,
    })
}

// ---------- nvidia-smi ----------

#[derive(Debug, Clone, Default)]
pub struct SmiInfo {
    pub name: Option<String>,
    pub temp_c: Option<f64>,
    pub power_w: Option<f64>,
    pub power_limit_w: Option<f64>,
    pub fan_pct: Option<f64>,
    pub usage: Option<f64>,
    pub vram_used_mib: Option<f64>,
    pub vram_total_mib: Option<f64>,
    pub mem_temp_c: Option<f64>,
    pub driver_version: Option<String>,
    pub power_default_w: Option<f64>,
    pub power_min_w: Option<f64>,
    pub power_max_w: Option<f64>,
}

pub fn parse_smi(line: &str) -> Option<SmiInfo> {
    let f: Vec<&str> = line.lines().next()?.split(',').map(str::trim).collect();
    if f.len() < 8 {
        return None;
    }
    let n = |s: &str| s.parse::<f64>().ok();
    Some(SmiInfo {
        name: Some(f[0].to_string()).filter(|s| !s.is_empty()),
        temp_c: n(f[1]),
        power_w: n(f[2]),
        power_limit_w: n(f[3]),
        fan_pct: n(f[4]),
        usage: n(f[5]),
        vram_used_mib: n(f[6]),
        vram_total_mib: n(f[7]),
        mem_temp_c: f.get(8).and_then(|s| n(s)).filter(|t| *t > 0.0),
        driver_version: f.get(9).map(|s| s.to_string()).filter(|s| !s.is_empty() && s.chars().next().is_some_and(|c| c.is_ascii_digit())),
        power_default_w: f.get(10).and_then(|s| n(s)),
        power_min_w: f.get(11).and_then(|s| n(s)),
        power_max_w: f.get(12).and_then(|s| n(s)),
    })
}

async fn nvidia_smi() -> Option<SmiInfo> {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if !*AVAILABLE.get_or_init(|| ao_core::cmd::which("nvidia-smi")) {
        return None;
    }
    let out = ao_core::cmd::run(
        "nvidia-smi",
        &[
            "-i",
            "0",
            "--query-gpu=name,temperature.gpu,power.draw,enforced.power.limit,fan.speed,utilization.gpu,memory.used,memory.total,temperature.memory,driver_version,power.default_limit,power.min_limit,power.max_limit",
            "--format=csv,noheader,nounits",
        ],
        Duration::from_secs(3),
    )
    .await;
    if !out.ok() {
        return None;
    }
    parse_smi(&out.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrade_guard_is_short_lived_and_consumed_once() {
        let dir = std::env::temp_dir().join(format!("ao-upgrade-{}-{}", std::process::id(), ao_core::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("preserve-running-on-upgrade.json");
        let now = 1_000_000i64;
        std::fs::write(&path, format!(r#"{{"expires_ms":{}}}"#, now + 60_000)).unwrap();
        assert!(take_upgrade_preserve_guard(&dir, now));
        assert!(!take_upgrade_preserve_guard(&dir, now));
        std::fs::write(&path, format!(r#"{{"expires_ms":{}}}"#, now - 1)).unwrap();
        assert!(!take_upgrade_preserve_guard(&dir, now));
        std::fs::write(&path, format!(r#"{{"expires_ms":{}}}"#, now + 300_001)).unwrap();
        assert!(!take_upgrade_preserve_guard(&dir, now));
        std::fs::write(&path, b"invalid").unwrap();
        assert!(!take_upgrade_preserve_guard(&dir, now));
        std::fs::remove_dir(&dir).unwrap();
    }


    #[tokio::test]
    async fn cyberghost_preflight_blocks_launch_and_backs_off() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let data = std::env::temp_dir().join(format!("alwayson-miner-vpn-{}-{}", std::process::id(), now_ms()));
        std::fs::create_dir_all(&data).unwrap();
        let ctx = Ctx::new(ao_core::paths::Paths { data: data.clone() });
        let attempts = Arc::new(AtomicUsize::new(0));
        let counter = attempts.clone();
        ctx.actions().register(ao_core::actions::spec("vpn.cyberghost.prepare_mining", "Test preflight"), move |_, _| {
            counter.fetch_add(1, Ordering::Relaxed);
            async { Err(ApiError::Conflict("Test tunnel unavailable".into())) }
        });
        let miner = Miner::new(ctx);
        miner.st.lock().p.desired.insert("prl".into());
        assert!(miner.ready_to_start("prl").await);
        assert_eq!(attempts.load(Ordering::Relaxed), 0);
        miner.st.lock().cfg.cyberghost_on_start = true;
        assert!(!miner.ready_to_start("prl").await);
        assert!(!miner.ready_to_start("prl").await);
        assert_eq!(attempts.load(Ordering::Relaxed), 1);
        assert!(miner.status()["vpn_start_message"].as_str().unwrap().contains("Test tunnel unavailable"));
        drop(miner);
        std::fs::remove_dir_all(data).unwrap();
    }

    #[tokio::test]
    async fn opens_pearl_wallet_only_when_not_running() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let data = std::env::temp_dir().join(format!("alwayson-miner-wallet-{}-{}", std::process::id(), now_ms()));
        std::fs::create_dir_all(&data).unwrap();
        let ctx = Ctx::new(ao_core::paths::Paths { data: data.clone() });
        let launches = Arc::new(AtomicUsize::new(0));
        let counter = launches.clone();
        ctx.actions().register(ao_core::actions::spec("apps.launch", "Test launch"), move |_, _| {
            counter.fetch_add(1, Ordering::Relaxed);
            async { Ok(json!({ "ok": true })) }
        });
        let miner = Miner::new(ctx);
        miner.launch_pearl_wallet_if_needed(true).await;
        assert_eq!(launches.load(Ordering::Relaxed), 0);
        miner.launch_pearl_wallet_if_needed(false).await;
        assert_eq!(launches.load(Ordering::Relaxed), 1);
        miner.launch_pearl_wallet_if_needed(false).await;
        assert_eq!(launches.load(Ordering::Relaxed), 1);
        drop(miner);
        std::fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn aggregate_precedence() {
        assert_eq!(aggregate(&[("mining", Some(true)), ("starting", None)], false), "mining");
        assert_eq!(aggregate(&[("mining", Some(false))], false), "retrying");
        assert_eq!(aggregate(&[("mining", Some(true))], true), "stopping");
        assert_eq!(aggregate(&[("paused", None), ("cooling", None)], false), "cooling");
        assert_eq!(aggregate(&[("paused", None), ("failed", None)], false), "paused");
        assert_eq!(aggregate(&[("stopped", None), ("failed", None)], false), "failed");
        assert_eq!(aggregate(&[("stopped", None)], false), "stopped");
    }

    #[test]
    fn hashrate_drop_detection() {
        let mut h: VecDeque<f64> = [100.0, 101.0, 99.0, 100.0, 102.0, 100.0, 98.0, 99.0].into();
        assert!(hashrate_drop_stats(&h).is_none());
        for _ in 0..3 {
            h.push_back(50.0);
        }
        let (base, cur) = hashrate_drop_stats(&h).unwrap();
        assert_eq!(base, 100.0);
        assert_eq!(cur, 50.0);
    }

    #[test]
    fn parses_nvidia_smi() {
        let s = parse_smi("NVIDIA GeForce RTX 5080 Laptop GPU, 78, 94.68, 95.00, [N/A], 99, 4341, 16303\n").unwrap();
        assert_eq!(s.temp_c, Some(78.0));
        assert_eq!(s.fan_pct, None);
        assert_eq!(s.vram_total_mib, Some(16303.0));
        assert_eq!(s.mem_temp_c, None);
        let s = parse_smi("NVIDIA A100, 60, 250, 300, 40, 99, 1000, 40000, 72\n").unwrap();
        assert_eq!(s.mem_temp_c, Some(72.0));
        let s = parse_smi("NVIDIA GeForce RTX 3080, 60, 250, 300, 40, 99, 1000, 10000, N/A\n").unwrap();
        assert_eq!(s.mem_temp_c, None);
        assert_eq!(s.driver_version, None);
        let s = parse_smi("NVIDIA GeForce RTX 5080 Laptop GPU, 70, 110.2, 150.00, [N/A], 99, 4341, 16303, [N/A], 581.57, 150.00, 5.00, 175.00\n").unwrap();
        assert_eq!(s.driver_version.as_deref(), Some("581.57"));
        assert_eq!((s.power_default_w, s.power_min_w, s.power_max_w), (Some(150.0), Some(5.0), Some(175.0)));
        let s = parse_smi("GPU, 70, 110.2, 150.00, 0, 99, 1, 2, [N/A], [N/A], [N/A], [N/A], [N/A]\n").unwrap();
        assert_eq!((s.driver_version, s.power_max_w), (None, None));
    }
}
