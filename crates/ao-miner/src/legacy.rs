//! One-time import from the Python project (`mining.local.json`, `.mining-state/`).
//! Files are read through Linux (`cat` in WSL on Windows). Wallets are never logged.
use serde_json::Value;
use std::time::Duration;

use ao_core::{cmd, Ctx};

use crate::bzminer::{int, num, text};
use crate::config::MinerConfig;
use crate::history::Point;

pub struct Imported {
    /// `mining.local.json` was found and applied.
    pub found_any: bool,
    /// Linux side answered (a missing file is then a definitive "nothing to import").
    pub reachable: bool,
    pub coins: Vec<String>,
    pub fields: usize,
    pub mining_seconds: Option<f64>,
    pub history: Vec<Point>,
}

const MISSING: &str = "__AO_MISSING__";

/// `Err` = Linux unreachable, `Ok(None)` = file missing.
async fn cat(ctx: &Ctx, path: &str) -> Result<Option<String>, ()> {
    let q = crate::proc::shell_quote(path);
    let out = cmd::linux(ctx, &format!("if [ -f {q} ]; then cat -- {q}; else echo {MISSING}; fi"), false, Duration::from_secs(30)).await;
    if !out.ok() {
        return Err(());
    }
    Ok((out.stdout.trim() != MISSING).then_some(out.stdout))
}

pub async fn import(ctx: &Ctx, cfg: &mut MinerConfig) -> anyhow::Result<Imported> {
    let dir = cfg.legacy.dir.trim_end_matches('/').to_string();
    let local = cat(ctx, &format!("{dir}/mining.local.json")).await;
    let mut res = Imported { found_any: false, reachable: local.is_ok(), coins: Vec::new(), fields: 0, mining_seconds: None, history: Vec::new() };
    if let Ok(Some(text)) = local {
        res.found_any = true;
        let v: Value = serde_json::from_str(&text).map_err(|e| anyhow::anyhow!("mining.local.json is not valid JSON: {e}"))?;
        let (coins, n) = apply_local(cfg, &v);
        res.coins = coins;
        res.fields = n;
    }
    if !res.found_any {
        return Ok(res);
    }
    if let Ok(Some(t)) = cat(ctx, &format!("{dir}/.mining-state/mining-time.json")).await {
        res.mining_seconds = serde_json::from_str::<Value>(&t).ok().and_then(|v| parse_mining_time(&v));
    }
    for name in ["performance.jsonl.1", "performance.jsonl"] {
        if let Ok(Some(t)) = cat(ctx, &format!("{dir}/.mining-state/{name}")).await {
            res.history.extend(parse_performance(&t));
        }
    }
    res.history.sort_by_key(|p| p.ts);
    res.history.dedup_by_key(|p| p.ts);
    Ok(res)
}

pub fn parse_mining_time(v: &Value) -> Option<f64> {
    num(v.get("seconds")).or_else(|| num(v.get("total_seconds"))).or_else(|| num(v.get("total"))).filter(|s| *s >= 0.0)
}

/// Merge the Python `mining.local.json` into `cfg`. Returns (coins touched, fields set).
pub fn apply_local(cfg: &mut MinerConfig, v: &Value) -> (Vec<String>, usize) {
    let mut n = 0;
    let mut touched = Vec::new();
    if let Some(coins) = v.get("coins").and_then(Value::as_object) {
        for (id, c) in coins {
            if crate::coins::coin(id).is_none() {
                continue;
            }
            let mut cc = cfg.coin(id);
            if let Some(w) = text(c.get("wallet")) {
                cc.wallet = w;
                n += 1;
            }
            if let Some(p) = text(c.get("pool")) {
                cc.pool = if p.contains("://") { p } else { format!("stratum+tcp://{p}") };
                n += 1;
            }
            if let Some(p) = int(c.get("api_port")).filter(|p| *p > 0 && *p < 65536) {
                cc.api_port = p as u16;
                n += 1;
            }
            if let Some(w) = text(c.get("worker")) {
                cc.worker = w;
                n += 1;
            }
            if let Some(i) = int(c.get("gpu_intensity")) {
                cc.gpu_intensity = i as u32;
                n += 1;
            }
            if let Some(t) = int(c.get("cpu_threads")) {
                cc.cpu_threads = t as u32;
                n += 1;
            }
            if let Some(r) = int(v.get("cpu_reserve_threads")) {
                cc.cpu_reserve_threads = r as u32;
            }
            cfg.coins.insert(id.clone(), cc);
            touched.push(id.clone());
        }
    }
    if let Some(en) = v.get("enabled").and_then(Value::as_array) {
        let ids: Vec<String> = en.iter().filter_map(|x| text(Some(x))).map(|s| s.to_ascii_lowercase()).filter(|s| crate::coins::coin(s).is_some()).collect();
        if !ids.is_empty() {
            for (id, c) in cfg.coins.iter_mut() {
                c.enabled = ids.contains(id);
            }
            cfg.default_coins = ids;
            n += 1;
        }
    }
    if let Some(t) = v.get("temperature_c") {
        let th = &mut cfg.thermal;
        for (k, dst) in [
            ("gpu_reduce", &mut th.gpu_reduce_c),
            ("gpu_stop", &mut th.gpu_stop_c),
            ("cpu_reduce", &mut th.cpu_reduce_c),
            ("cpu_stop", &mut th.cpu_stop_c),
        ] {
            if let Some(x) = num(t.get(k)) {
                *dst = x;
                n += 1;
            }
        }
        if let Some(s) = int(t.get("sustain_seconds")) {
            th.sustain_seconds = s;
            n += 1;
        }
    }
    if let Some(r) = v.get("restart") {
        let rc = &mut cfg.restart;
        if let Some(x) = int(r.get("limit")) {
            rc.limit = x as u32;
            n += 1;
        }
        for (k, dst) in [
            ("base_seconds", &mut rc.base_seconds),
            ("max_seconds", &mut rc.max_seconds),
            ("disconnect_seconds", &mut rc.disconnect_seconds),
            ("healthy_reset_seconds", &mut rc.healthy_reset_seconds),
        ] {
            if let Some(x) = int(r.get(k)) {
                *dst = x;
                n += 1;
            }
        }
    }
    if let Some(e) = num(v.get("electricity_usd_per_kwh")) {
        cfg.electricity_usd_per_kwh = e;
        n += 1;
    }
    if let Some(p) = num(v.get("pool_cache_seconds")).filter(|p| *p >= 30.0) {
        cfg.pool_refresh_seconds = p as u64;
    }
    if let Some(p) = num(v.get("market_cache_seconds")).filter(|p| *p >= 60.0) {
        cfg.market_refresh_seconds = p as u64;
    }
    (touched, n)
}

/// `.mining-state/performance.jsonl` → history points (bad lines / NUL padding skipped).
pub fn parse_performance(text: &str) -> Vec<Point> {
    let mut out = Vec::new();
    for line in text.split(['\n', '\0']) {
        let l = line.trim();
        if l.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(l) else { continue };
        let Some(t) = num(v.get("time")) else { continue };
        let hw = v.get("hardware");
        let mut p = Point {
            ts: (t * 1000.0) as i64,
            gpu_temp_c: hw.and_then(|h| num(h.get("gpu_c"))),
            cpu_temp_c: hw.and_then(|h| num(h.get("cpu_c"))),
            power_w: hw.and_then(|h| num(h.get("gpu_w"))),
            ..Default::default()
        };
        let mut est = None::<f64>;
        if let Some(coins) = v.get("coins").and_then(Value::as_object) {
            for (id, c) in coins {
                if let Some(h) = num(c.get("hashrate")) {
                    p.hashrate.insert(id.clone(), h);
                }
                if let Some(a) = num(c.get("accepted")) {
                    p.accepted.insert(id.clone(), a);
                }
                if let Some(e) = num(c.get("estimated_daily_usd")) {
                    est = Some(est.unwrap_or(0.0) + e);
                }
            }
        }
        p.est_daily_usd = est;
        out.push(p);
    }
    out.sort_by_key(|p| p.ts);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn applies_local_json() {
        let mut cfg = MinerConfig::default();
        let v = json!({
            "coins": {
                "prl": {"wallet": "prlWALLETxxxxxxxx", "pool": "stratum+tcp://us.pearl.herominers.com:1200", "api_port": 4014, "gpu_intensity": 0},
                "xmr": {"wallet": "4xmrWALLETxxxxxxx", "pool": "us.monero.herominers.com:1111", "api_port": 4016, "cpu_threads": 6},
                "doge": {"wallet": "x"}
            },
            "enabled": ["prl"],
            "temperature_c": {"gpu_reduce": 84, "gpu_stop": 88, "sustain_seconds": 20},
            "restart": {"limit": 3},
            "electricity_usd_per_kwh": 0.13
        });
        let (coins, n) = apply_local(&mut cfg, &v);
        assert_eq!(coins, vec!["prl", "xmr"]);
        assert!(n >= 10);
        assert_eq!(cfg.coin("xmr").pool, "stratum+tcp://us.monero.herominers.com:1111");
        assert_eq!(cfg.coin("xmr").cpu_threads, 6);
        assert!(!cfg.coin("xmr").enabled);
        assert_eq!(cfg.default_coins, vec!["prl"]);
        assert_eq!(cfg.thermal.gpu_stop_c, 88.0);
        assert_eq!(cfg.restart.limit, 3);
        assert_eq!(cfg.electricity_usd_per_kwh, 0.13);
        assert!(cfg.validate().is_ok());
        assert_eq!(parse_mining_time(&json!({"seconds": 334082.7})), Some(334082.7));
    }

    #[test]
    fn parses_performance_lines() {
        let text = "{\"time\": 1796701019.6, \"hardware\": {\"gpu_c\": 78.0, \"gpu_w\": 94.68, \"cpu_c\": null}, \"coins\": {\"prl\": {\"hashrate\": 105456747130816.8, \"accepted\": 235, \"estimated_daily_usd\": 1.4}}}\n\0\0\0{bad\n{\"time\": 1796701050.0, \"coins\": {}}\n";
        let p = parse_performance(text);
        assert_eq!(p.len(), 2);
        assert_eq!(p[0].ts, 1796701019600);
        assert_eq!(p[0].gpu_temp_c, Some(78.0));
        assert_eq!(p[0].cpu_temp_c, None);
        assert_eq!(p[0].est_daily_usd, Some(1.4));
        assert_eq!(p[0].hashrate["prl"], 105456747130816.8);
    }
}
