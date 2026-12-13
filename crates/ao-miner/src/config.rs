//! `[miner]` section of config.toml.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::coins::{self, CoinDef};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct MinerConfig {
    /// Master switch; when false the module only monitors (no starts, no auto-start).
    pub enabled: bool,
    /// BzMiner binary inside Linux (WSL on Windows).
    pub bzminer_path: String,
    /// Host the BzMiner HTTP APIs are polled on (WSL mirrored networking → localhost).
    pub api_host: String,
    /// Start `default_coins` when the agent boots.
    pub auto_start: bool,
    /// Connect CyberGhost and verify the mining environment's route before starting work.
    pub cyberghost_on_start: bool,
    /// Optional VPN profile name to connect before mining (defaults to "CyberGhost").
    pub vpn_on_start_name: Option<String>,
    /// If the agent restarts while mining, pick up where it left off.
    pub resume_after_restart: bool,
    /// Coins started by a bare `POST /miner/start`.
    pub default_coins: Vec<String>,
    pub coins: BTreeMap<String, CoinConfig>,
    pub thermal: ThermalConfig,
    pub restart: RestartConfig,
    pub rules: RulesConfig,
    /// For net profit (`0` = ignore electricity).
    pub electricity_usd_per_kwh: f64,
    /// Added to measured miner power for electricity cost (rest of the laptop, PSU losses…).
    pub extra_watts: f64,
    pub pool_refresh_seconds: u64,
    pub market_refresh_seconds: u64,
    /// Desktop toasts for important events (thermal stop, failures, payouts).
    pub notify_desktop: bool,
    /// Optional actions run when mining starts / fully stops (e.g. a fan profile from `ao-system`).
    pub on_start_action: Option<ActionHook>,
    pub on_stop_action: Option<ActionHook>,
    pub legacy: LegacyConfig,
    /// Profit switching: per device, mine the enabled coin (with a wallet) that nets the most
    /// after electricity, and idle the device while electricity costs more than any coin pays.
    pub auto_switch: bool,
    /// Hysteresis for `auto_switch`: only move a device to another coin when it nets at least this
    /// many USD/day more than the current one.
    pub auto_switch_min_gain_usd: f64,
    /// GPU tuning applied live by the agent (no miner restart). `None` = driver default.
    pub gpu_oc: GpuOc,
    /// Time-of-use electricity windows (local time); the first matching window wins, otherwise
    /// `electricity_usd_per_kwh` applies.
    pub tou_rates: Vec<TouRate>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct GpuOc {
    pub power_limit_w: Option<f64>,
    pub core_lock_mhz: Option<f64>,
    pub mem_offset_mhz: Option<f64>,
}

impl GpuOc {
    pub fn validate(&self) -> Result<(), String> {
        let bad = |v: Option<f64>, lo: f64, hi: f64| v.is_some_and(|v| !v.is_finite() || v < lo || v > hi);
        if bad(self.power_limit_w, 60.0, 175.0) {
            return Err("GPU power limit must be 60–175 W".into());
        }
        if bad(self.core_lock_mhz, 1000.0, 2700.0) {
            return Err("Core clock lock must be 1000–2700 MHz".into());
        }
        if bad(self.mem_offset_mhz, -1000.0, 2000.0) {
            return Err("Memory offset must be between −1000 and +2000 MHz".into());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct TouRate {
    /// `HH:MM` local time (inclusive).
    pub from: String,
    /// `HH:MM` local time (exclusive); `to < from` wraps past midnight.
    pub to: String,
    /// USD per kWh.
    pub price: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct CoinConfig {
    pub enabled: bool,
    pub wallet: String,
    pub pool: String,
    pub api_port: u16,
    pub worker: String,
    /// BzMiner `--intensity` for GPU coins (0 = BzMiner default).
    pub gpu_intensity: u32,
    /// RandomX threads (0 = auto: leave `cpu_reserve_threads` free, cap at 8).
    pub cpu_threads: u32,
    pub cpu_reserve_threads: u32,
    /// Extra BzMiner arguments appended verbatim.
    pub extra_args: Vec<String>,
    /// Failover pool: used after the main pool has been unreachable for
    /// `restart.disconnect_seconds` (switching back on the next failure).
    pub backup_pool: Option<String>,
}

impl Default for CoinConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            wallet: String::new(),
            pool: String::new(),
            api_port: 0,
            worker: String::new(),
            gpu_intensity: 0,
            cpu_threads: 0,
            cpu_reserve_threads: 4,
            extra_args: Vec::new(),
            backup_pool: None,
        }
    }
}

impl CoinConfig {
    /// The configured backup pool, if any (blank = none).
    pub fn backup(&self) -> Option<&str> {
        self.backup_pool.as_deref().map(str::trim).filter(|s| !s.is_empty())
    }

    /// Equal for launch purposes (fields that need a miner restart when changed).
    pub fn same_launch(&self, o: &Self) -> bool {
        let strip = |c: &Self| Self { backup_pool: None, enabled: true, ..c.clone() };
        strip(self) == strip(o)
    }

    pub fn defaults_for(def: &CoinDef) -> Self {
        Self {
            pool: def.default_pool.into(),
            api_port: def.default_port,
            worker: def.default_worker.into(),
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ThermalConfig {
    pub enabled: bool,
    pub gpu_reduce_c: f64,
    pub gpu_stop_c: f64,
    pub cpu_reduce_c: f64,
    pub cpu_stop_c: f64,
    /// How long a limit must be exceeded before acting.
    pub sustain_seconds: u64,
    /// After a thermal stop: how long temps must stay below `reduce - resume_margin` before resuming.
    pub cooldown_seconds: u64,
    pub resume_margin_c: f64,
}

impl Default for ThermalConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            gpu_reduce_c: 85.0,
            gpu_stop_c: 89.0,
            cpu_reduce_c: 88.0,
            cpu_stop_c: 95.0,
            sustain_seconds: 15,
            cooldown_seconds: 60,
            resume_margin_c: 5.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct RestartConfig {
    pub limit: u32,
    pub base_seconds: u64,
    pub max_seconds: u64,
    /// API unreachable / pool disconnected this long → restart the process.
    pub disconnect_seconds: u64,
    /// Healthy this long → restart counter resets.
    pub healthy_reset_seconds: u64,
}

impl Default for RestartConfig {
    fn default() -> Self {
        Self { limit: 5, base_seconds: 5, max_seconds: 180, disconnect_seconds: 60, healthy_reset_seconds: 300 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct RulesConfig {
    pub enabled: bool,
    /// Only mine when no keyboard/mouse input for `idle_minutes` (Windows only).
    pub require_idle: bool,
    pub idle_minutes: u64,
    pub require_ac_power: bool,
    /// Allowed time windows (local time). Empty = any time.
    pub windows: Vec<ScheduleWindow>,
    /// Pause while any of these processes run (case-insensitive, `.exe` optional), e.g. games.
    pub pause_processes: Vec<String>,
    /// Don't start GPU coins while the GPU is busier than this (%) without us. 0 = off.
    pub gpu_busy_pct: f64,
    /// Rules must be satisfied this long before mining resumes (avoids flapping).
    pub resume_delay_seconds: u64,
}

impl Default for RulesConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            require_idle: false,
            idle_minutes: 10,
            require_ac_power: false,
            windows: Vec::new(),
            pause_processes: Vec::new(),
            gpu_busy_pct: 0.0,
            resume_delay_seconds: 60,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct ScheduleWindow {
    /// `mon`..`sun`; empty = every day. For overnight windows the day is the start day.
    pub days: Vec<String>,
    /// `HH:MM` local time.
    pub start: String,
    pub end: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct ActionHook {
    pub id: String,
    pub args: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct LegacyConfig {
    /// The old Python project (Linux path; read through WSL on Windows).
    pub dir: String,
    /// Set after the one-time import of `mining.local.json` + `.mining-state`.
    pub imported: bool,
}

impl Default for LegacyConfig {
    fn default() -> Self {
        Self { dir: "~/Documents/Code/Python/temp/crypto".into(), imported: false }
    }
}

impl Default for MinerConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            bzminer_path: "/home/tobin/.local/bin/bzminer".into(),
            api_host: "127.0.0.1".into(),
            auto_start: false,
            cyberghost_on_start: false,
            vpn_on_start_name: None,
            resume_after_restart: true,
            default_coins: vec!["prl".into()],
            coins: coins::COINS.iter().map(|d| (d.id.to_string(), CoinConfig::defaults_for(d))).collect(),
            thermal: ThermalConfig::default(),
            restart: RestartConfig::default(),
            rules: RulesConfig::default(),
            electricity_usd_per_kwh: 0.0,
            extra_watts: 0.0,
            pool_refresh_seconds: 90,
            market_refresh_seconds: 600,
            notify_desktop: true,
            on_start_action: None,
            on_stop_action: None,
            legacy: LegacyConfig::default(),
            auto_switch: false,
            auto_switch_min_gain_usd: 0.10,
            gpu_oc: GpuOc::default(),
            tou_rates: Vec::new(),
        }
    }
}

impl MinerConfig {
    pub fn retain_pearl(&mut self) {
        self.coins.retain(|id, _| id == "prl");
        self.coins.entry("prl".into()).or_insert_with(|| CoinConfig::defaults_for(&coins::COINS[0]));
        self.default_coins = vec!["prl".into()];
    }

    /// Effective per-coin config: user values with blanks filled from the coin table.
    pub fn coin(&self, id: &str) -> CoinConfig {
        let def = coins::coin(id);
        let mut c = self.coins.get(id).cloned().unwrap_or_else(|| def.map(CoinConfig::defaults_for).unwrap_or_default());
        if let Some(d) = def {
            if c.pool.trim().is_empty() {
                c.pool = d.default_pool.into();
            }
            if c.api_port == 0 {
                c.api_port = d.default_port;
            }
            if c.worker.trim().is_empty() {
                c.worker = d.default_worker.into();
            }
        }
        c
    }

    /// Wallet strings (for redacting logs).
    pub fn wallets(&self) -> Vec<String> {
        self.coins.values().map(|c| c.wallet.trim().to_string()).filter(|w| w.len() >= 8).collect()
    }

    pub fn validate(&self) -> Result<(), String> {
        for id in self.coins.keys() {
            if coins::coin(id).is_none() {
                return Err(format!("unknown coin '{id}' (supported: prl)"));
            }
        }
        for def in coins::COINS {
            let c = self.coin(def.id);
            if !(c.pool.starts_with("stratum+tcp://") || c.pool.starts_with("stratum+ssl://") || c.pool.starts_with("stratum://"))
                || pool_host(&c.pool).is_none()
            {
                return Err(format!("{}: pool must look like stratum+tcp://host:port", def.id));
            }
            if let Some(b) = c.backup() {
                if parse_stratum(b).is_none() {
                    return Err(format!("{}: backup_pool must look like stratum+tcp://host:port", def.id));
                }
            }
            if !c.wallet.is_empty() && !valid_token(&c.wallet) {
                return Err(format!("{}: wallet contains invalid characters", def.id));
            }
            if !valid_token(&c.worker) {
                return Err(format!("{}: worker contains invalid characters", def.id));
            }
            if c.extra_args.iter().any(|a| a.contains('\0') || a.contains('\n')) {
                return Err(format!("{}: invalid extra_args", def.id));
            }
        }
        for id in &self.default_coins {
            if coins::coin(id).is_none() {
                return Err(format!("default_coins: unknown coin '{id}'"));
            }
        }
        let t = &self.thermal;
        if !self.auto_switch_min_gain_usd.is_finite() || !(0.0..=100.0).contains(&self.auto_switch_min_gain_usd) {
            return Err("auto_switch_min_gain_usd must be 0–100 (USD/day)".into());
        }
        if t.gpu_reduce_c >= t.gpu_stop_c || t.cpu_reduce_c >= t.cpu_stop_c {
            return Err("thermal: *_reduce_c must be below *_stop_c".into());
        }
        if self.bzminer_path.trim().is_empty() || self.bzminer_path.contains(['\n', '\0']) {
            return Err("bzminer_path is invalid".into());
        }
        for w in &self.rules.windows {
            if crate::rules::parse_hhmm(&w.start).is_none() || crate::rules::parse_hhmm(&w.end).is_none() {
                return Err(format!("rules.windows: bad time '{}'-'{}' (use HH:MM)", w.start, w.end));
            }
            for d in &w.days {
                if crate::rules::parse_day(d).is_none() {
                    return Err(format!("rules.windows: bad day '{d}'"));
                }
            }
        }
        if self.electricity_usd_per_kwh < 0.0 || !self.electricity_usd_per_kwh.is_finite() {
            return Err("electricity_usd_per_kwh must be >= 0".into());
        }
        self.gpu_oc.validate()?;
        if self.tou_rates.len() > 24 {
            return Err("tou_rates: at most 24 windows".into());
        }
        for r in &self.tou_rates {
            if crate::rules::parse_hhmm(&r.from).is_none() || crate::rules::parse_hhmm(&r.to).is_none() {
                return Err(format!("tou_rates: bad time '{}'-'{}' (use HH:MM)", r.from, r.to));
            }
            if !r.price.is_finite() || r.price < 0.0 || r.price > 10.0 {
                return Err("tou_rates: price must be 0–10 USD/kWh".into());
            }
        }
        Ok(())
    }
}

fn valid_token(s: &str) -> bool {
    !s.is_empty() && s.len() <= 256 && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-+:@/".contains(c))
}

/// Strict pool URL: `stratum(+tcp|+ssl|+tls)://host:port` → `(host, port, tls)`.
pub fn parse_stratum(url: &str) -> Option<(String, u16, bool)> {
    let url = url.trim();
    let (scheme, rest) = url.split_once("://")?;
    let tls = match scheme.to_ascii_lowercase().as_str() {
        "stratum" | "stratum+tcp" => false,
        "stratum+ssl" | "stratum+tls" => true,
        _ => return None,
    };
    let (host, port) = rest.rsplit_once(':')?;
    let ok_host = !host.is_empty() && host.len() <= 253 && host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    let ok_port = (2..=5).contains(&port.len()) && port.chars().all(|c| c.is_ascii_digit());
    let port: u16 = port.parse().ok().filter(|p| *p > 0 && ok_port)?;
    ok_host.then(|| (host.to_ascii_lowercase(), port, tls))
}

/// `stratum+tcp://us.pearl.herominers.com:1200` → `us.pearl.herominers.com`.
pub fn pool_host(url: &str) -> Option<String> {
    let rest = url.split("://").nth(1)?;
    let host = rest.split(['/', ':']).next()?.trim();
    (!host.is_empty()).then(|| host.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_validate_and_fill() {
        let c = MinerConfig::default();
        assert!(c.validate().is_ok());
        assert_eq!(c.coin("prl").api_port, 4014);
        assert_eq!(pool_host(&c.coin("prl").pool).as_deref(), Some("us.pearl.herominers.com"));
        let mut c2 = c.clone();
        c2.coins.insert("erg".into(), CoinConfig::default());
        assert!(c2.validate().unwrap_err().contains("unknown coin"));
        c2.retain_pearl();
        assert_eq!(c2, c);
        let mut c3 = c.clone();
        c3.coins.get_mut("prl").unwrap().wallet = "abc; rm -rf /".into();
        assert!(c3.validate().is_err());
        let mut c4 = c.clone();
        c4.coins.get_mut("prl").unwrap().pool = String::new(); // falls back to default
        assert!(c4.validate().is_ok());
    }

    #[test]
    fn new_fields_validate() {
        let mut c = MinerConfig::default();
        c.gpu_oc.power_limit_w = Some(90.0);
        c.gpu_oc.core_lock_mhz = Some(1800.0);
        assert!(c.validate().is_ok());
        c.gpu_oc.power_limit_w = Some(40.0);
        assert!(c.validate().unwrap_err().contains("60–175"));
        c.gpu_oc.power_limit_w = None;
        c.gpu_oc.mem_offset_mhz = Some(-2000.0);
        assert!(c.validate().is_err());
        c.gpu_oc.mem_offset_mhz = None;
        c.tou_rates.push(TouRate { from: "16:00".into(), to: "21:00".into(), price: 0.42 });
        assert!(c.validate().is_ok());
        c.tou_rates.push(TouRate { from: "25:00".into(), to: "21:00".into(), price: 0.42 });
        assert!(c.validate().is_err());
        c.tou_rates.pop();
        c.coins.get_mut("prl").unwrap().backup_pool = Some("stratum+tcp://de.pearl.herominers.com:1190".into());
        assert!(c.validate().is_ok());
        c.coins.get_mut("prl").unwrap().backup_pool = Some("http://evil;rm".into());
        assert!(c.validate().is_err());
        c.coins.get_mut("prl").unwrap().backup_pool = Some("  ".into());
        assert!(c.validate().is_ok());
    }

    #[test]
    fn stratum_urls() {
        assert_eq!(parse_stratum("stratum+tcp://Pool.Example.com:1190"), Some(("pool.example.com".into(), 1190, false)));
        assert_eq!(parse_stratum("stratum+ssl://x.io:443"), Some(("x.io".into(), 443, true)));
        assert_eq!(parse_stratum("stratum://x.io:3333").map(|p| p.2), Some(false));
        assert!(parse_stratum("stratum+tcp://x.io").is_none());
        assert!(parse_stratum("http://x.io:80").is_none());
        assert!(parse_stratum("stratum+tcp://x io:80").is_none());
        assert!(parse_stratum("stratum+tcp://x.io:0").is_none());
        assert!(parse_stratum("stratum+tcp://x.io:123456").is_none());
    }

    #[test]
    fn toml_roundtrip() {
        let mut c = MinerConfig::default();
        c.gpu_oc.power_limit_w = Some(95.0);
        c.tou_rates.push(TouRate { from: "21:00".into(), to: "07:00".into(), price: 0.12 });
        c.coins.get_mut("prl").unwrap().backup_pool = Some("stratum+tcp://de.pearl.herominers.com:1190".into());
        c.rules.windows.push(ScheduleWindow { days: vec!["mon".into()], start: "22:00".into(), end: "07:00".into() });
        c.on_start_action = Some(ActionHook { id: "perf.set_mode".into(), args: serde_json::json!({"mode":"turbo"}).as_object().unwrap().clone() });
        let v = toml::Value::try_from(&c).unwrap();
        let back: MinerConfig = v.try_into().unwrap();
        assert_eq!(back, c);
    }
}
