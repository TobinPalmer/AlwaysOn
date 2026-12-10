//! Static coin table (what the Python project hard-coded in `mining_config.py` / `mining_data.py`).

/// Which hardware a coin mines on. Drives BzMiner flags and which thermal sensor guards it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Device {
    Gpu,
    Cpu,
}

impl Device {
    pub fn as_str(self) -> &'static str {
        match self {
            Device::Gpu => "gpu",
            Device::Cpu => "cpu",
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct CoinDef {
    /// Config / API id (`prl`, `erg`, `xmr`).
    pub id: &'static str,
    pub symbol: &'static str,
    pub name: &'static str,
    /// BzMiner `-a` algorithm.
    pub algo: &'static str,
    /// HeroMiners pool subdomain (`https://{pool_name}.herominers.com/api`).
    pub pool_name: &'static str,
    pub coingecko_id: &'static str,
    /// Display scale for hashrate text (`105.46 TH/s`).
    pub unit_scale: f64,
    pub unit: &'static str,
    /// Atomic units per coin (pool balances are reported in atomic units).
    pub atomic: f64,
    pub device: Device,
    pub default_port: u16,
    pub default_pool: &'static str,
    pub default_worker: &'static str,
    /// Fallback developer fee (fraction) if `bzminer --list-algos` is unavailable.
    pub default_dev_fee: f64,
}

pub const COINS: &[CoinDef] = &[
    CoinDef {
        id: "prl",
        symbol: "PRL",
        name: "Pearl",
        algo: "pearl",
        pool_name: "pearl",
        coingecko_id: "pearl-2",
        unit_scale: 1e12,
        unit: "TH/s",
        atomic: 1e8,
        device: Device::Gpu,
        default_port: 4014,
        default_pool: "stratum+tcp://us.pearl.herominers.com:1200",
        default_worker: "g14",
        default_dev_fee: 0.02,
    },
    CoinDef {
        id: "erg",
        symbol: "ERG",
        name: "Ergo",
        algo: "ergo",
        pool_name: "ergo",
        coingecko_id: "ergo",
        unit_scale: 1e6,
        unit: "MH/s",
        atomic: 1e9,
        device: Device::Gpu,
        default_port: 4015,
        default_pool: "stratum+tcp://us.ergo.herominers.com:1180",
        default_worker: "g14-erg",
        default_dev_fee: 0.01,
    },
    CoinDef {
        id: "xmr",
        symbol: "XMR",
        name: "Monero",
        algo: "randomx",
        pool_name: "monero",
        coingecko_id: "monero",
        unit_scale: 1e3,
        unit: "kH/s",
        atomic: 1e12,
        device: Device::Cpu,
        default_port: 4016,
        default_pool: "stratum+tcp://us.monero.herominers.com:1111",
        default_worker: "g14-xmr",
        default_dev_fee: 0.01,
    },
];

pub fn coin(id: &str) -> Option<&'static CoinDef> {
    COINS.iter().find(|c| c.id == id)
}

pub fn ids() -> impl Iterator<Item = &'static str> {
    COINS.iter().map(|c| c.id)
}

/// `105.46 TH/s`, or `—` for no reading (same format as the Python `rate_text`).
pub fn rate_text(def: &CoinDef, rate: Option<f64>) -> String {
    match rate {
        Some(r) => format!("{:.2} {}", r / def.unit_scale, def.unit),
        None => "—".into(),
    }
}

/// Human hashrate with automatic SI prefix (used for efficiency, e.g. `1.11 TH/W`).
pub fn si(value: f64, suffix: &str) -> String {
    const P: [(&str, f64); 6] = [("P", 1e15), ("T", 1e12), ("G", 1e9), ("M", 1e6), ("k", 1e3), ("", 1.0)];
    for (p, s) in P {
        if value.abs() >= s {
            return format!("{:.2} {p}{suffix}", value / s);
        }
    }
    format!("{value:.2} {suffix}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_text_matches_python() {
        let prl = coin("prl").unwrap();
        assert_eq!(rate_text(prl, Some(105456747130816.8)), "105.46 TH/s");
        assert_eq!(rate_text(prl, None), "—");
        assert_eq!(rate_text(coin("xmr").unwrap(), Some(5000.0)), "5.00 kH/s");
        assert_eq!(si(1.1e12, "H/W"), "1.10 TH/W");
    }
}
