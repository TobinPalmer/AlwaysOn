//! Persisted per-day AI usage ledger (`<data>/ai/usage_daily.json`) for `GET /ai/usage/history`.
//! The runner's in-memory stats reset on restart; this keeps calls/tokens per local day and model.
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::OnceLock;

/// Days kept on disk.
const KEEP_DAYS: usize = 120;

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

struct Log {
    file: PathBuf,
    days: Mutex<Ledger>,
}

static LOG: OnceLock<Log> = OnceLock::new();

pub fn init(file: PathBuf) {
    let days: Ledger = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let _ = LOG.set(Log { file, days: Mutex::new(days) });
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
        let tmp = log.file.with_extension("json.tmp");
        if std::fs::write(&tmp, bytes).is_ok() {
            let _ = std::fs::rename(&tmp, &log.file);
        }
    }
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
        let mut sum = Counts::default();
        for c in day.models.values() {
            sum.add(c);
        }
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
}
