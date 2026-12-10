//! Persisted AI usage ledgers for `GET /ai/usage/history`: per local day (`<data>/ai/usage_daily.json`,
//! `?days=N`) and per hour (`<data>/ai/usage_hourly.json`, `?hours=N`, last 7 days).
//! The runner's in-memory stats reset on restart; these keep calls/tokens per period and model.
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::OnceLock;

/// Days kept on disk.
const KEEP_DAYS: usize = 120;
/// Hours kept on disk.
pub const KEEP_HOURS: usize = 168;
const HOUR_MS: i64 = 3_600_000;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Counts {
    pub calls: u64,
    pub errors: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

impl Counts {
    fn add(&mut self, o: &Counts) {
        self.calls += o.calls;
        self.errors += o.errors;
        self.input_tokens += o.input_tokens;
        self.output_tokens += o.output_tokens;
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Day {
    #[serde(default)]
    pub models: BTreeMap<String, Counts>,
    /// Calls per feature (`chat`, `briefing`, `command`…).
    #[serde(default)]
    pub features: BTreeMap<String, u64>,
}

/// `date (YYYY-MM-DD, local) → Day`
pub type Ledger = BTreeMap<String, Day>;

/// `hour start (unix ms, UTC-aligned) → Day`
pub type Hourly = BTreeMap<i64, Day>;

struct Log {
    file: PathBuf,
    hourly_file: PathBuf,
    days: Mutex<Ledger>,
    hours: Mutex<Hourly>,
}

static LOG: OnceLock<Log> = OnceLock::new();

fn load<T: serde::de::DeserializeOwned + Default>(file: &std::path::Path) -> T {
    std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn write_atomic(file: &std::path::Path, bytes: &[u8]) {
    let tmp = file.with_extension("json.tmp");
    if std::fs::write(&tmp, bytes).is_ok() {
        let _ = std::fs::rename(&tmp, file);
    }
}

/// `dir` = `<data>/ai`.
pub fn init(dir: PathBuf) {
    let file = dir.join("usage_daily.json");
    let hourly_file = dir.join("usage_hourly.json");
    let days: Ledger = load(&file);
    let hours: Hourly = load(&hourly_file);
    let _ = LOG.set(Log { file, hourly_file, days: Mutex::new(days), hours: Mutex::new(hours) });
}

pub fn hour_start(ms: i64) -> i64 {
    ms.div_euclid(HOUR_MS) * HOUR_MS
}

pub fn add_hour(h: &mut Hourly, start_ms: i64, feature: &str, model: &str, c: &Counts) {
    let d = h.entry(hour_start(start_ms)).or_default();
    d.models.entry(model.to_string()).or_default().add(c);
    *d.features.entry(feature.to_string()).or_default() += c.calls;
    let newest = h.keys().next_back().copied().unwrap_or(start_ms);
    let cutoff = newest - KEEP_HOURS as i64 * HOUR_MS;
    h.retain(|k, _| *k > cutoff);
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

pub fn add(ledger: &mut Ledger, date: &str, feature: &str, model: &str, c: &Counts) {
    let d = ledger.entry(date.to_string()).or_default();
    d.models.entry(model.to_string()).or_default().add(c);
    *d.features.entry(feature.to_string()).or_default() += c.calls;
    while ledger.len() > KEEP_DAYS {
        let first = ledger.keys().next().cloned();
        if let Some(k) = first {
            ledger.remove(&k);
        }
    }
}

/// Record one finished turn (called by the runner).
pub fn record(feature: &str, model: &str, ok: bool, input_tokens: u64, output_tokens: u64) {
    let Some(log) = LOG.get() else { return };
    let c = Counts { calls: 1, errors: u64::from(!ok), input_tokens, output_tokens };
    let snapshot = {
        let mut d = log.days.lock();
        add(&mut d, &today(), feature, model, &c);
        serde_json::to_vec(&*d)
    };
    if let Ok(bytes) = snapshot {
        write_atomic(&log.file, &bytes);
    }
    let snapshot = {
        let mut h = log.hours.lock();
        add_hour(&mut h, ao_core::now_ms(), feature, model, &c);
        serde_json::to_vec(&*h)
    };
    if let Ok(bytes) = snapshot {
        write_atomic(&log.hourly_file, &bytes);
    }
}

/// Forget all persisted usage (daily + hourly ledgers).
pub fn reset() {
    let Some(log) = LOG.get() else { return };
    log.days.lock().clear();
    log.hours.lock().clear();
    write_atomic(&log.file, b"{}");
    write_atomic(&log.hourly_file, b"{}");
}

fn sum(day: &Day) -> Counts {
    let mut s = Counts::default();
    for c in day.models.values() {
        s.add(c);
    }
    s
}

/// `{hours:[{start_ms, calls, errors, input_tokens, output_tokens, models, features}]}`, oldest first,
/// one entry per hour (zero-filled) ending with the current hour.
pub fn history_hours_of(h: &Hourly, hours: usize, now_ms: i64) -> Value {
    let hours = hours.clamp(1, KEEP_HOURS);
    let cur = hour_start(now_ms);
    let out: Vec<Value> = (0..hours as i64)
        .rev()
        .map(|i| {
            let start = cur - i * HOUR_MS;
            let day = h.get(&start).cloned().unwrap_or_default();
            let s = sum(&day);
            json!({
                "start_ms": start,
                "calls": s.calls,
                "errors": s.errors,
                "input_tokens": s.input_tokens,
                "output_tokens": s.output_tokens,
                "models": day.models,
                "features": day.features,
            })
        })
        .collect();
    json!({ "hours": out })
}

pub fn history_hours(hours: usize) -> Value {
    let h = LOG.get().map(|l| l.hours.lock().clone()).unwrap_or_default();
    history_hours_of(&h, hours, ao_core::now_ms())
}

/// `{days:[{date, calls, errors, input_tokens, output_tokens, models:{<model>:Counts}, features:{<feature>:calls}}], totals:Counts}`,
/// oldest first, one entry per day (zero-filled) ending today.
pub fn history_of(ledger: &Ledger, days: usize, today: chrono::NaiveDate) -> Value {
    let days = days.clamp(1, KEEP_DAYS);
    let mut out = Vec::with_capacity(days);
    let mut totals = Counts::default();
    for i in (0..days).rev() {
        let date = (today - chrono::Duration::days(i as i64)).format("%Y-%m-%d").to_string();
        let day = ledger.get(&date).cloned().unwrap_or_default();
        let sum = sum(&day);
        totals.add(&sum);
        out.push(json!({
            "date": date,
            "calls": sum.calls,
            "errors": sum.errors,
            "input_tokens": sum.input_tokens,
            "output_tokens": sum.output_tokens,
            "models": day.models,
            "features": day.features,
        }));
    }
    json!({ "days": out, "totals": totals })
}

pub fn history(days: usize) -> Value {
    let ledger = LOG.get().map(|l| l.days.lock().clone()).unwrap_or_default();
    history_of(&ledger, days, chrono::Local::now().date_naive())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ledger_history() {
        let mut l = Ledger::new();
        let c = |calls, err| Counts { calls, errors: err, input_tokens: 10 * calls, output_tokens: 2 * calls };
        add(&mut l, "2026-12-08", "chat", "flash", &c(2, 0));
        add(&mut l, "2026-12-08", "briefing", "flash", &c(1, 1));
        add(&mut l, "2026-12-09", "chat", "pro", &c(1, 0));
        let today = chrono::NaiveDate::from_ymd_opt(2026, 12, 9).unwrap();
        let h = history_of(&l, 3, today);
        let d = h["days"].as_array().unwrap();
        assert_eq!(d.len(), 3);
        assert_eq!(d[0]["date"], "2026-12-07");
        assert_eq!(d[0]["calls"], 0);
        assert_eq!(d[1]["calls"], 3);
        assert_eq!(d[1]["errors"], 1);
        assert_eq!(d[1]["models"]["flash"]["input_tokens"], 30);
        assert_eq!(d[1]["features"]["chat"], 2);
        assert_eq!(d[2]["models"]["pro"]["calls"], 1);
        assert_eq!(h["totals"]["calls"], 4);
    }

    #[test]
    fn hourly_history() {
        let mut h = Hourly::new();
        let c = |calls| Counts { calls, errors: 0, input_tokens: 5 * calls, output_tokens: calls };
        let now = 1_765_000_000_000 + 1_234_567; // somewhere inside an hour
        add_hour(&mut h, now, "chat", "flash", &c(2));
        add_hour(&mut h, now - HOUR_MS, "title", "flash", &c(1));
        add_hour(&mut h, now - 200 * HOUR_MS, "old", "flash", &c(9)); // already beyond retention
        assert_eq!(h.len(), 2);
        let v = history_hours_of(&h, 3, now);
        let a = v["hours"].as_array().unwrap();
        assert_eq!(a.len(), 3);
        assert_eq!(a[2]["start_ms"], hour_start(now));
        assert_eq!(a[2]["calls"], 2);
        assert_eq!(a[1]["features"]["title"], 1);
        assert_eq!(a[0]["calls"], 0);
        assert_eq!(a[2]["start_ms"].as_i64().unwrap() - a[1]["start_ms"].as_i64().unwrap(), HOUR_MS);
        let roundtrip: Hourly = serde_json::from_str(&serde_json::to_string(&h).unwrap()).unwrap();
        assert_eq!(roundtrip.len(), 2);
    }
}
