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
    /// Config / API id (`prl`).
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
];

pub fn coin(id: &str) -> Option<&'static CoinDef> {
    COINS.iter().find(|c| c.id == id)
}

pub fn ids() -> impl Iterator<Item = &'static str> {
    COINS.iter().map(|c| c.id)
}

/// `105.46 TH/s` (scaling above `def.unit` to `PH/s`, `EH/s`, … when needed), or `—` for no reading.
pub fn rate_text(def: &CoinDef, rate: Option<f64>) -> String {
    match rate {
        Some(r) if r.abs() >= def.unit_scale * 1000.0 => si(r, "H/s"),
        Some(r) => format!("{:.2} {}", r / def.unit_scale, def.unit),
        None => "—".into(),
    }
}

/// Human hashrate with automatic SI prefix (supports up to `QH/s` / `QH/W`).
pub fn si(value: f64, suffix: &str) -> String {
    const P: [(&str, f64); 11] = [
        ("Q", 1e30),
        ("R", 1e27),
        ("Y", 1e24),
        ("Z", 1e21),
        ("E", 1e18),
        ("P", 1e15),
        ("T", 1e12),
        ("G", 1e9),
        ("M", 1e6),
        ("k", 1e3),
        ("", 1.0),
    ];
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
        assert_eq!(rate_text(prl, Some(1.5e15)), "1.50 PH/s");
        assert_eq!(rate_text(prl, Some(2.4e18)), "2.40 EH/s");
        assert_eq!(rate_text(prl, Some(1.2e21)), "1.20 ZH/s");
        assert_eq!(rate_text(prl, Some(3.5e24)), "3.50 YH/s");
        assert_eq!(rate_text(prl, None), "—");
        assert_eq!(ids().collect::<Vec<_>>(), vec!["prl"]);
        assert_eq!(si(1.1e12, "H/W"), "1.10 TH/W");
        assert_eq!(si(2.5e18, "H/s"), "2.50 EH/s");
    }
}
