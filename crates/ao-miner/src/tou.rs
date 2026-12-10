//! Time-of-use electricity rates (`[miner] tou_rates`). Same semantics as the web's Earnings page:
//! a window `from..to` contains minute `m` when `from <= m < to`, or (`to < from`, wraps midnight)
//! `m >= from || m < to`; `from == to` never matches. The first matching window wins, otherwise the
//! standard `electricity_usd_per_kwh` applies.
use chrono::Timelike;

use crate::config::TouRate;
use crate::rules::parse_hhmm;

pub fn contains(r: &TouRate, m: u32) -> bool {
    let (Some(a), Some(b)) = (parse_hhmm(&r.from), parse_hhmm(&r.to)) else { return false };
    if a == b {
        false
    } else if a < b {
        a <= m && m < b
    } else {
        m >= a || m < b
    }
}

/// USD/kWh at local minute-of-day `m`.
pub fn rate_at(rates: &[TouRate], standard: f64, m: u32) -> f64 {
    rates.iter().find(|r| contains(r, m)).map(|r| r.price).unwrap_or(standard)
}

/// USD/kWh right now (local time).
pub fn rate_now(rates: &[TouRate], standard: f64) -> f64 {
    let t = chrono::Local::now();
    rate_at(rates, standard, t.hour() * 60 + t.minute())
}

/// 24 h average USD/kWh (5-minute samples), for "per day" projections of round-the-clock mining.
pub fn average(rates: &[TouRate], standard: f64) -> f64 {
    if rates.is_empty() {
        return standard;
    }
    let n = 1440 / 5;
    (0..n).map(|i| rate_at(rates, standard, i * 5)).sum::<f64>() / n as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(from: &str, to: &str, price: f64) -> TouRate {
        TouRate { from: from.into(), to: to.into(), price }
    }

    #[test]
    fn windows_and_wrap() {
        let rates = vec![r("16:00", "21:00", 0.40), r("21:00", "07:00", 0.10)];
        assert_eq!(rate_at(&rates, 0.2, 16 * 60), 0.40);
        assert_eq!(rate_at(&rates, 0.2, 21 * 60 - 1), 0.40);
        assert_eq!(rate_at(&rates, 0.2, 21 * 60), 0.10);
        assert_eq!(rate_at(&rates, 0.2, 3 * 60), 0.10);
        assert_eq!(rate_at(&rates, 0.2, 7 * 60), 0.2);
        assert_eq!(rate_at(&[r("08:00", "08:00", 9.0)], 0.2, 8 * 60), 0.2);
        // 5 h @ .40 + 10 h @ .10 + 9 h @ .20
        let avg = average(&rates, 0.2);
        assert!((avg - (5.0 * 0.4 + 10.0 * 0.1 + 9.0 * 0.2) / 24.0).abs() < 1e-9);
        assert_eq!(average(&[], 0.3), 0.3);
    }
}
