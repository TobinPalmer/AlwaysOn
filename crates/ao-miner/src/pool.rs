//! Pool (HeroMiners) and market (CoinGecko) data + income estimates.
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::bzminer::{int, num, text};
use crate::coins::CoinDef;

/// HeroMiners API base for a pool URL, if the pool is HeroMiners.
pub fn herominers_api(def: &CoinDef, pool_url: &str) -> Option<String> {
    let host = crate::config::pool_host(pool_url)?;
    host.ends_with("herominers.com").then(|| format!("https://{}.herominers.com/api", def.pool_name))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Network {
    /// Network hashrate (H/s).
    pub hashps: f64,
    /// Average block time (s).
    pub block_seconds: f64,
    /// Block reward in coins.
    pub reward: f64,
    /// Pool fee fraction.
    pub pool_fee: f64,
    pub min_payout: Option<f64>,
}

/// HeroMiners `/stats` → network numbers.
pub fn parse_network(v: &Value, def: &CoinDef) -> Option<Network> {
    let cfg = v.get("config");
    let net = v.get("network")?;
    let units = cfg.and_then(|c| num(c.get("coinUnits"))).filter(|u| *u > 0.0).unwrap_or(def.atomic);
    let block_seconds = num(net.get("difficultyTarget"))
        .or_else(|| cfg.and_then(|c| num(c.get("coinDifficultyTarget"))))
        .filter(|b| *b > 0.0)?;
    let hashps = num(net.get("networkHashps"))
        .or_else(|| num(net.get("hashrate")))
        .filter(|h| *h > 0.0)
        .or_else(|| num(net.get("difficulty")).map(|d| d / block_seconds))
        .filter(|h| *h > 0.0)?;
    let reward = v
        .get("lastblock")
        .and_then(|b| num(b.get("reward")))
        .or_else(|| num(net.get("reward")))
        .filter(|r| *r > 0.0)?
        / units;
    let pool_fee = cfg.and_then(|c| num(c.get("fee"))).unwrap_or(0.0) / 100.0;
    let min_payout = cfg.and_then(|c| num(c.get("minPaymentThreshold"))).map(|m| m / units);
    Some(Network { hashps, block_seconds, reward, pool_fee, min_payout })
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Payment {
    /// Unix seconds.
    pub ts: i64,
    pub tx: String,
    /// Coins.
    pub amount: f64,
    pub fee: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Account {
    /// Unpaid balance (coins).
    pub balance: f64,
    pub paid: f64,
    /// balance + paid — monotonically increasing, used for session/today deltas.
    pub total: f64,
    /// Pool-side hashrate (H/s).
    pub hashrate: Option<f64>,
    pub last_share: Option<i64>,
    pub shares_good: Option<u64>,
    pub workers: Vec<Worker>,
    /// Newest first.
    pub payments: Vec<Payment>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Worker {
    pub name: String,
    pub hashrate: Option<f64>,
    pub last_share: Option<i64>,
}

/// HeroMiners `/stats_address?address=…`. `{"error":"Not found"}` (no shares yet) → empty account.
pub fn parse_account(v: &Value, def: &CoinDef) -> Option<Account> {
    if let Some(e) = v.get("error") {
        return text(Some(e)).filter(|e| e.to_ascii_lowercase().contains("not found")).map(|_| Account::default());
    }
    let stats = v.get("stats")?;
    let balance = num(stats.get("balance")).unwrap_or(0.0) / def.atomic;
    let paid = num(stats.get("paid")).unwrap_or(0.0) / def.atomic;
    let mut payments = Vec::new();
    if let Some(list) = v.get("payments").and_then(Value::as_array) {
        // Alternating ["tx:amount:fee[:mixin]", "unix_ts", …]
        for pair in list.chunks(2) {
            let (Some(desc), Some(ts)) = (pair.first().and_then(|x| text(Some(x))), pair.get(1).and_then(|x| num(Some(x)))) else {
                continue;
            };
            let parts: Vec<&str> = desc.split(':').collect();
            if parts.len() < 2 {
                continue;
            }
            payments.push(Payment {
                ts: ts as i64,
                tx: parts[0].to_string(),
                amount: parts[1].parse::<f64>().unwrap_or(0.0) / def.atomic,
                fee: parts.get(2).and_then(|f| f.parse::<f64>().ok()).unwrap_or(0.0) / def.atomic,
            });
        }
    }
    payments.sort_by(|a, b| b.ts.cmp(&a.ts));
    let workers = v
        .get("workers")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|w| {
                    Some(Worker {
                        name: text(w.get("name"))?,
                        hashrate: num(w.get("hashrate")),
                        last_share: num(w.get("lastShare")).map(|x| x as i64),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Some(Account {
        balance,
        paid,
        total: balance + paid,
        hashrate: num(stats.get("hashrate")),
        last_share: num(stats.get("lastShare")).map(|x| x as i64),
        shares_good: int(stats.get("shares_good")),
        workers,
        payments,
    })
}

/// CoinGecko `simple/price` → USD price for `id`.
pub fn parse_price(v: &Value, coingecko_id: &str) -> Option<f64> {
    num(v.get(coingecko_id)?.get("usd")).filter(|p| *p > 0.0)
}

/// Estimated USD/day for `rate` H/s (Python `income`).
pub fn income(rate: f64, net: &Network, price: f64, dev_fee: f64) -> f64 {
    if rate <= 0.0 || net.hashps <= 0.0 || net.block_seconds <= 0.0 {
        return 0.0;
    }
    rate / net.hashps * (86400.0 / net.block_seconds) * net.reward * price * (1.0 - dev_fee) * (1.0 - net.pool_fee)
}

/// Electricity cost per day for `watts`.
pub fn electricity_per_day(watts: f64, usd_per_kwh: f64) -> f64 {
    (watts.max(0.0) / 1000.0) * 24.0 * usd_per_kwh.max(0.0)
}

/// Payments newer than `last_ts` (oldest first). `None` = first look: report nothing.
pub fn new_payments<'a>(acct: &'a Account, last_ts: Option<i64>) -> Vec<&'a Payment> {
    let Some(last) = last_ts else { return Vec::new() };
    let mut v: Vec<&Payment> = acct.payments.iter().filter(|p| p.ts > last).collect();
    v.sort_by_key(|p| p.ts);
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coins::coin;
    use serde_json::json;

    // Shapes modeled on the HeroMiners responses the Python project consumed (synthetic values).
    fn stats_fixture() -> Value {
        json!({
            "config": {"coinUnits": 100000000, "coinDifficultyTarget": 120, "fee": 0.9, "minPaymentThreshold": 100000000, "paymentsInterval": 7200},
            "network": {"difficulty": 1.2e16, "height": 123456},
            "lastblock": {"reward": 625000000, "height": 123455}
        })
    }

    #[test]
    fn parses_network() {
        let n = parse_network(&stats_fixture(), coin("prl").unwrap()).unwrap();
        assert_eq!(n.block_seconds, 120.0);
        assert_eq!(n.hashps, 1e14);
        assert_eq!(n.reward, 6.25);
        assert!((n.pool_fee - 0.009).abs() < 1e-12);
        assert_eq!(n.min_payout, Some(1.0));
        let explicit = json!({"config":{"coinDifficultyTarget":120},"network":{"networkHashps":"5e9","difficultyTarget":60},"lastblock":{"reward":"1000000000"}});
        let n2 = parse_network(&explicit, coin("erg").unwrap()).unwrap();
        assert_eq!((n2.hashps, n2.block_seconds, n2.reward), (5e9, 60.0, 1.0));
        assert!(parse_network(&json!({"error":"x"}), coin("erg").unwrap()).is_none());
    }

    #[test]
    fn parses_account_and_payments() {
        let v = json!({
            "stats": {"balance": "52279833", "paid": "303424857", "shares_good": 812, "hashrate": "104000000000000", "lastShare": "1796701000"},
            "payments": ["aaa111:103028561:48457", "1796645663", "bbb222:100000000:50000:0", "1796000000", "garbage"],
            "workers": [{"name":"g14","hashrate":1.04e14,"lastShare":1796701000}]
        });
        let a = parse_account(&v, coin("prl").unwrap()).unwrap();
        assert!((a.balance - 0.52279833).abs() < 1e-12);
        assert!((a.total - 3.5570469).abs() < 1e-9);
        assert_eq!(a.payments.len(), 2);
        assert_eq!(a.payments[0].tx, "aaa111");
        assert!((a.payments[0].amount - 1.03028561).abs() < 1e-12);
        assert_eq!(a.payments[1].ts, 1796000000);
        assert_eq!(a.workers[0].name, "g14");
        assert_eq!(a.shares_good, Some(812));
        assert_eq!(parse_account(&json!({"error":"Not found"}), coin("prl").unwrap()), Some(Account::default()));
        assert_eq!(parse_account(&json!({"error":"Rate limited"}), coin("prl").unwrap()), None);

        assert!(new_payments(&a, None).is_empty());
        let fresh = new_payments(&a, Some(1796000000));
        assert_eq!(fresh.len(), 1);
        assert_eq!(fresh[0].tx, "aaa111");
        assert_eq!(new_payments(&a, Some(1)).len(), 2);
    }

    #[test]
    fn parses_coingecko() {
        let v = json!({"pearl-2":{"usd":0.42},"ergo":{"usd":"1.1"},"monero":{}});
        assert_eq!(parse_price(&v, "pearl-2"), Some(0.42));
        assert_eq!(parse_price(&v, "ergo"), Some(1.1));
        assert_eq!(parse_price(&v, "monero"), None);
    }

    #[test]
    fn income_matches_python() {
        let net = Network { hashps: 1e7, block_seconds: 120.0, reward: 0.6, pool_fee: 0.01, min_payout: None };
        let v = income(5000.0, &net, 100.0, 0.01);
        assert!((v - 21.17016).abs() < 1e-6, "{v}");
        assert_eq!(income(0.0, &net, 100.0, 0.01), 0.0);
        assert!((electricity_per_day(100.0, 0.15) - 0.36).abs() < 1e-12);
    }

    #[test]
    fn api_only_for_herominers() {
        let prl = coin("prl").unwrap();
        assert_eq!(herominers_api(prl, "stratum+tcp://us.pearl.herominers.com:1200").as_deref(), Some("https://pearl.herominers.com/api"));
        assert_eq!(herominers_api(prl, "stratum+tcp://pool.example.com:1200"), None);
    }
}
