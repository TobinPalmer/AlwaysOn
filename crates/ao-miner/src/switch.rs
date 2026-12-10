//! Auto-switch (`[miner] auto_switch`): per device, keep mining the coin with the best net
//! USD/day (pool income at the measured hashrate − electricity at the current time-of-use rate),
//! idle the device while every coin costs more than it earns, and resume when one pays again.
//! Only coins the agent has measured (hashrate/power while mining) are candidates.
use std::sync::atomic::{AtomicI64, Ordering};

use serde::{Deserialize, Serialize};

use ao_core::timeline::Level;

use crate::coins::{self, Device};
use crate::pool;
use crate::supervisor::Miner;

/// Minimum time between switches on one device.
pub const MIN_SWITCH_MS: i64 = 30 * 60_000;
const EVAL_EVERY_MS: i64 = 60_000;
const KEEP: usize = 200;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct SwitchEvent {
    pub ts_ms: i64,
    pub device: String,
    pub from: Option<String>,
    pub to: Option<String>,
    pub gain_usd_day: f64,
    pub reason: String,
}

/// Measured performance of a coin (EMA while mining).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Perf {
    pub hashrate: f64,
    pub power_w: Option<f64>,
    pub updated_ms: i64,
}

#[derive(Debug, Clone)]
pub struct Candidate {
    pub id: String,
    pub name: String,
    /// Net USD/day right now.
    pub net: f64,
}

/// A switch decision: new coin (`None` = idle), net/day gained, reason.
pub type Decision = (Option<String>, f64, String);

fn name_of(c: &[Candidate], id: &str) -> String {
    c.iter().find(|x| x.id == id).map(|x| x.name.clone()).unwrap_or_else(|| id.to_string())
}

/// Pure decision for one device. `current = None` means auto-switch idled the device.
/// `min_gain` = USD/day another coin must beat the current one by (`auto_switch_min_gain_usd`).
pub fn decide(current: Option<&str>, cands: &[Candidate], now: i64, last_switch_ms: Option<i64>, min_gain: f64) -> Option<Decision> {
    if last_switch_ms.is_some_and(|t| now - t < MIN_SWITCH_MS) {
        return None;
    }
    let best = cands.iter().max_by(|a, b| a.net.partial_cmp(&b.net).unwrap_or(std::cmp::Ordering::Equal))?;
    match current {
        None => (best.net > 0.02).then(|| (Some(best.id.clone()), best.net, format!("{} pays again", best.name))),
        Some(c) => {
            let cur = cands.iter().find(|x| x.id == c)?;
            if best.net < 0.0 && cur.net < 0.0 {
                return Some((None, -cur.net, format!("Peak rate — {} cost more than it earned", cur.name)));
            }
            let gain = best.net - cur.net;
            // A coin that pays beats one that loses money even below the minimum gain.
            if best.id != cur.id && gain > 0.0 && (gain >= min_gain.max(0.0) || (cur.net < 0.0 && best.net > 0.0)) {
                let why = if cur.net > 0.0 {
                    format!("{} paid {:.0}% more", best.name, gain / cur.net * 100.0)
                } else {
                    format!("{} pays, {} didn't", best.name, name_of(cands, c))
                };
                return Some((Some(best.id.clone()), gain, why));
            }
            None
        }
    }
}

/// Runs at the end of each supervisor tick: records per-coin performance and, when enabled,
/// switches coins / idles devices by editing the desired set (applied on the next tick).
pub fn tick(m: &Miner, now: i64) {
    static LAST_EVAL: AtomicI64 = AtomicI64::new(0);
    let mut events: Vec<String> = Vec::new();
    {
        let mut st = m.st.lock();
        let gpu_power = st.gpu.power_w;
        for def in coins::COINS {
            let rt = &st.coins[def.id];
            if rt.state != "mining" {
                continue;
            }
            let Some(h) = rt.sample.as_ref().and_then(|s| s.hashrate).filter(|h| *h > 0.0) else { continue };
            let pw = rt.sample.as_ref().and_then(|s| s.power_w).or(if def.device == Device::Gpu { gpu_power } else { None });
            let p = st.p.perf.entry(def.id.to_string()).or_default();
            let a = if p.hashrate > 0.0 { 0.1 } else { 1.0 };
            p.hashrate = p.hashrate * (1.0 - a) + h * a;
            p.power_w = match (p.power_w, pw) {
                (Some(o), Some(n)) => Some(o * (1.0 - a) + n * a),
                (o, n) => n.or(o),
            };
            p.updated_ms = now;
        }
        let busy = st.bench_intensity.is_some() || crate::bench::running();
        if !st.cfg.auto_switch || !st.cfg.enabled || busy || st.hold.is_some() || now - LAST_EVAL.load(Ordering::Relaxed) < EVAL_EVERY_MS {
            return;
        }
        LAST_EVAL.store(now, Ordering::Relaxed);
        let rate = crate::tou::rate_now(&st.cfg.tou_rates, st.cfg.electricity_usd_per_kwh);
        for device in [Device::Gpu, Device::Cpu] {
            let dev = device.as_str().to_string();
            let on_dev: Vec<String> = st.p.desired.iter().filter(|d| coins::coin(d).is_some_and(|c| c.device == device)).cloned().collect();
            let idle = st.p.auto_idle.contains(&dev);
            // Leave devices the user isn't mining on, or deliberately mines several coins on.
            if on_dev.len() > 1 || (on_dev.is_empty() && !idle) {
                continue;
            }
            let current = on_dev.first().cloned();
            if current.as_ref().is_some_and(|c| st.coins.get(c.as_str()).is_none_or(|r| r.state != "mining")) {
                continue;
            }
            let cands: Vec<Candidate> = coins::COINS
                .iter()
                .filter(|d| d.device == device)
                .filter_map(|d| {
                    let cc = st.cfg.coin(d.id);
                    if !cc.enabled || cc.wallet.trim().is_empty() {
                        return None;
                    }
                    let perf = st.p.perf.get(d.id).filter(|p| p.hashrate > 0.0)?;
                    let net = st.p.market.network.get(d.id)?;
                    let price = *st.p.market.prices.get(d.id)?;
                    let fee = st.dev_fees.get(d.algo).copied().unwrap_or(d.default_dev_fee);
                    let income = pool::income(perf.hashrate, net, price, fee);
                    let cost = pool::electricity_per_day(perf.power_w.unwrap_or(0.0), rate);
                    Some(Candidate { id: d.id.to_string(), name: d.name.to_string(), net: income - cost })
                })
                .collect();
            let last = st.p.last_switch_ms.get(&dev).copied();
            let min_gain = st.cfg.auto_switch_min_gain_usd;
            let Some((to, gain, reason)) = decide(current.as_deref(), &cands, now, last, min_gain) else { continue };
            if let Some(c) = &current {
                st.p.desired.remove(c);
            }
            match &to {
                Some(t) => {
                    st.p.desired.insert(t.clone());
                    st.p.paused.remove(t);
                    st.p.auto_idle.remove(&dev);
                }
                None => {
                    st.p.auto_idle.insert(dev.clone());
                }
            }
            st.p.last_switch_ms.insert(dev.clone(), now);
            let ev = SwitchEvent { ts_ms: now, device: dev, from: current, to, gain_usd_day: (gain * 100.0).round() / 100.0, reason };
            events.push(format!("Auto-switch: {} (+${:.2}/day)", ev.reason, ev.gain_usd_day));
            st.p.switches.push_back(ev);
            while st.p.switches.len() > KEEP {
                st.p.switches.pop_front();
            }
        }
    }
    if !events.is_empty() {
        for e in events {
            m.notify(Level::Info, &e, None, false);
        }
        m.save_state();
    }
}

impl Miner {
    /// `GET /miner/switches`: newest first.
    pub fn switches(&self) -> serde_json::Value {
        let st = self.st.lock();
        let v: Vec<&SwitchEvent> = st.p.switches.iter().rev().collect();
        serde_json::json!({ "switches": v })
    }

    /// The user took control of a device (start/stop): auto-switch no longer keeps it idle.
    pub fn clear_auto_idle(&self, ids: &[&str]) {
        let mut st = self.st.lock();
        for id in ids {
            if let Some(d) = coins::coin(id) {
                st.p.auto_idle.remove(d.device.as_str());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(id: &str, net: f64) -> Candidate {
        Candidate { id: id.into(), name: id.to_uppercase(), net }
    }

    const G: f64 = 0.10;

    #[test]
    fn switches_to_clearly_better_coin() {
        let d = decide(Some("erg"), &[c("erg", 1.0), c("prl", 1.2)], 0, None, G).unwrap();
        assert_eq!(d.0.as_deref(), Some("prl"));
        assert!((d.1 - 0.2).abs() < 1e-9);
        assert_eq!(d.2, "PRL paid 20% more");
        // within the hysteresis band: stay
        assert!(decide(Some("erg"), &[c("erg", 1.0), c("prl", 1.03)], 0, None, G).is_none());
        // a larger configured minimum gain holds it
        assert!(decide(Some("erg"), &[c("erg", 1.0), c("prl", 1.2)], 0, None, 0.5).is_none());
        // zero minimum: any real gain switches
        assert!(decide(Some("erg"), &[c("erg", 1.0), c("prl", 1.03)], 0, None, 0.0).is_some());
        assert!(decide(Some("erg"), &[c("erg", 1.0), c("prl", 1.0)], 0, None, 0.0).is_none());
        // cooldown
        assert!(decide(Some("erg"), &[c("erg", 1.0), c("prl", 2.0)], MIN_SWITCH_MS - 1, Some(0), G).is_none());
        // unknown current coin: leave it
        assert!(decide(Some("xmr"), &[c("prl", 2.0)], 0, None, G).is_none());
    }

    #[test]
    fn idles_and_resumes() {
        let d = decide(Some("prl"), &[c("prl", -0.11), c("erg", -0.3)], 0, None, G).unwrap();
        assert_eq!(d.0, None);
        assert_eq!(d.2, "Peak rate — PRL cost more than it earned");
        assert!(decide(None, &[c("prl", 0.01)], 0, None, G).is_none());
        let d = decide(None, &[c("prl", 0.4), c("erg", 0.1)], 0, None, G).unwrap();
        assert_eq!(d.0.as_deref(), Some("prl"));
        assert_eq!(d.2, "PRL pays again");
        // one coin still pays: switch to it rather than idle
        let d = decide(Some("prl"), &[c("prl", -0.1), c("erg", 0.2)], 0, None, G).unwrap();
        assert_eq!(d.0.as_deref(), Some("erg"));
    }
}
