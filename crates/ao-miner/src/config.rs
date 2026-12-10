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
        }
    }
}

impl CoinConfig {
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
        }
    }
}

impl MinerConfig {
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
        let mut ports = BTreeMap::new();
        for (id, _) in &self.coins {
            if coins::coin(id).is_none() {
                return Err(format!("unknown coin '{id}' (supported: prl, erg, xmr)"));
            }
        }
        for def in coins::COINS {
            let c = self.coin(def.id);
            if let Some(other) = ports.insert(c.api_port, def.id) {
                return Err(format!("{} and {} use the same api_port {}", other, def.id, c.api_port));
            }
            if !(c.pool.starts_with("stratum+tcp://") || c.pool.starts_with("stratum+ssl://") || c.pool.starts_with("stratum://"))
                || pool_host(&c.pool).is_none()
            {
                return Err(format!("{}: pool must look like stratum+tcp://host:port", def.id));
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
        if self.electricity_usd_per_kwh < 0.0 {
            return Err("electricity_usd_per_kwh must be >= 0".into());
        }
        Ok(())
    }
}

fn valid_token(s: &str) -> bool {
    !s.is_empty() && s.len() <= 256 && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-+:@/".contains(c))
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
        assert_eq!(c.coin("xmr").api_port, 4016);
        assert_eq!(pool_host(&c.coin("prl").pool).as_deref(), Some("us.pearl.herominers.com"));
        let mut c2 = c.clone();
        c2.coins.get_mut("erg").unwrap().api_port = 4014;
        assert!(c2.validate().unwrap_err().contains("same api_port"));
        let mut c3 = c.clone();
        c3.coins.get_mut("prl").unwrap().wallet = "abc; rm -rf /".into();
        assert!(c3.validate().is_err());
        let mut c4 = c.clone();
        c4.coins.get_mut("prl").unwrap().pool = String::new(); // falls back to default
        assert!(c4.validate().is_ok());
    }

    #[test]
    fn toml_roundtrip() {
        let mut c = MinerConfig::default();
        c.rules.windows.push(ScheduleWindow { days: vec!["mon".into()], start: "22:00".into(), end: "07:00".into() });
        c.on_start_action = Some(ActionHook { id: "perf.set_mode".into(), args: serde_json::json!({"mode":"turbo"}).as_object().unwrap().clone() });
        let v = toml::Value::try_from(&c).unwrap();
        let back: MinerConfig = v.try_into().unwrap();
        assert_eq!(back, c);
    }
}
