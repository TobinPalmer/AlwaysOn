//! Persisted time series: 30 s samples (kept 48 h) and 5 min averages (kept 40 d), as jsonl.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Point {
    /// Unix ms (bucket start for aggregated points).
    pub ts: i64,
    /// H/s per coin.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub hashrate: BTreeMap<String, f64>,
    /// Accepted shares per coin (cumulative per process session).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub accepted: BTreeMap<String, f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gpu_temp_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_temp_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power_w: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub est_daily_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub net_daily_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unpaid_usd: Option<f64>,
    /// Pool balance+paid per coin (coins).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub earned: BTreeMap<String, f64>,
}

pub const FINE_KEEP_MS: i64 = 48 * 3600 * 1000;
pub const COARSE_KEEP_MS: i64 = 40 * 86400 * 1000;
pub const COARSE_STEP_MS: i64 = 5 * 60 * 1000;

#[derive(Default)]
struct Acc {
    sum: BTreeMap<&'static str, (f64, u32)>,
    maps: BTreeMap<(&'static str, String), (f64, u32)>,
    last_maps: BTreeMap<(&'static str, String), f64>,
}

impl Acc {
    fn add(&mut self, k: &'static str, v: Option<f64>) {
        if let Some(v) = v.filter(|v| v.is_finite()) {
            let e = self.sum.entry(k).or_default();
            e.0 += v;
            e.1 += 1;
        }
    }
    fn push(&mut self, p: &Point) {
        self.add("gpu", p.gpu_temp_c);
        self.add("cpu", p.cpu_temp_c);
        self.add("pw", p.power_w);
        self.add("est", p.est_daily_usd);
        self.add("net", p.net_daily_usd);
        self.add("unp", p.unpaid_usd);
        for (c, v) in &p.hashrate {
            let e = self.maps.entry(("h", c.clone())).or_default();
            e.0 += v;
            e.1 += 1;
        }
        for (c, v) in &p.accepted {
            self.last_maps.insert(("a", c.clone()), *v);
        }
        for (c, v) in &p.earned {
            self.last_maps.insert(("e", c.clone()), *v);
        }
    }
    fn avg(&self, k: &str) -> Option<f64> {
        self.sum.get(k).filter(|(_, n)| *n > 0).map(|(s, n)| round(s / *n as f64))
    }
    fn finish(&self, ts: i64) -> Point {
        let mut p = Point {
            ts,
            gpu_temp_c: self.avg("gpu"),
            cpu_temp_c: self.avg("cpu"),
            power_w: self.avg("pw"),
            est_daily_usd: self.avg("est"),
            net_daily_usd: self.avg("net"),
            unpaid_usd: self.avg("unp"),
            ..Default::default()
        };
        for ((k, c), (s, n)) in &self.maps {
            if *k == "h" && *n > 0 {
                p.hashrate.insert(c.clone(), (s / *n as f64).round());
            }
        }
        for ((k, c), v) in &self.last_maps {
            match *k {
                "a" => p.accepted.insert(c.clone(), *v),
                _ => p.earned.insert(c.clone(), *v),
            };
        }
        p
    }
}

fn round(v: f64) -> f64 {
    (v * 1e4).round() / 1e4
}

/// Average points into fixed buckets of `step_ms` (bucket start = ts rounded down).
pub fn bucket(points: &[Point], step_ms: i64) -> Vec<Point> {
    let step = step_ms.max(1);
    let mut out: Vec<Point> = Vec::new();
    let mut cur: Option<(i64, Acc)> = None;
    let mut sorted: Vec<&Point> = points.iter().collect();
    sorted.sort_by_key(|p| p.ts);
    for p in sorted {
        let b = p.ts - p.ts.rem_euclid(step);
        match &mut cur {
            Some((k, acc)) if *k == b => acc.push(p),
            _ => {
                if let Some((k, acc)) = cur.take() {
                    out.push(acc.finish(k));
                }
                let mut acc = Acc::default();
                acc.push(p);
                cur = Some((b, acc));
            }
        }
    }
    if let Some((k, acc)) = cur {
        out.push(acc.finish(k));
    }
    out
}

pub fn read(path: &Path, since_ms: i64) -> Vec<Point> {
    let Ok(f) = std::fs::File::open(path) else { return Vec::new() };
    std::io::BufReader::new(f)
        .split(b'\n')
        .map_while(Result::ok)
        .filter_map(|l| {
            let s = String::from_utf8_lossy(&l);
            let s = s.trim_matches(|c: char| c.is_whitespace() || c == '\0');
            serde_json::from_str::<Point>(s).ok()
        })
        .filter(|p| p.ts >= since_ms)
        .collect()
}

pub fn append(path: &Path, points: &[Point]) -> std::io::Result<()> {
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    let mut buf = String::new();
    for p in points {
        buf.push_str(&serde_json::to_string(p).unwrap_or_default());
        buf.push('\n');
    }
    f.write_all(buf.as_bytes())
}

/// Rewrite `path` keeping only points newer than `since_ms`.
pub fn prune(path: &Path, since_ms: i64) -> std::io::Result<()> {
    let keep = read(path, since_ms);
    let tmp = path.with_extension("jsonl.tmp");
    let _ = std::fs::remove_file(&tmp);
    append(&tmp, &keep)?;
    std::fs::rename(tmp, path)
}

pub struct Store {
    pub fine: PathBuf,
    pub coarse: PathBuf,
    pending: Vec<Point>,
    pending_bucket: Option<i64>,
    last_prune_ms: i64,
}

impl Store {
    pub fn new(dir: &Path) -> Self {
        Self { fine: dir.join("history-30s.jsonl"), coarse: dir.join("history-5m.jsonl"), pending: Vec::new(), pending_bucket: None, last_prune_ms: 0 }
    }

    /// Record a 30 s sample; rolls up 5 min averages as buckets close.
    pub fn record(&mut self, p: Point) {
        let _ = append(&self.fine, std::slice::from_ref(&p));
        let b = p.ts - p.ts.rem_euclid(COARSE_STEP_MS);
        if self.pending_bucket.is_some_and(|pb| pb != b) {
            self.flush_coarse();
        }
        self.pending_bucket = Some(b);
        self.pending.push(p);
        let now = ao_core::now_ms();
        if now - self.last_prune_ms > 3600 * 1000 {
            self.last_prune_ms = now;
            let _ = prune(&self.fine, now - FINE_KEEP_MS);
            let _ = prune(&self.coarse, now - COARSE_KEEP_MS);
        }
    }

    pub fn flush_coarse(&mut self) {
        if self.pending.is_empty() {
            return;
        }
        let agg = bucket(&self.pending, COARSE_STEP_MS);
        let _ = append(&self.coarse, &agg);
        self.pending.clear();
        self.pending_bucket = None;
    }

    /// `1h` | `24h` | `7d` | `30d` → points bucketed to ≤ ~360 entries.
    pub fn query(&self, range: &str, now: i64) -> Option<(i64, i64, Vec<Point>)> {
        let (span, fine) = match range {
            "1h" => (3_600_000, true),
            "6h" => (6 * 3_600_000, true),
            "24h" | "1d" => (86_400_000, true),
            "7d" => (7 * 86_400_000, false),
            "30d" => (30 * 86_400_000, false),
            _ => return None,
        };
        let since = now - span;
        let mut pts = if fine { read(&self.fine, since) } else { read(&self.coarse, since) };
        if !fine {
            // include the not-yet-flushed current bucket
            pts.extend(bucket(&self.pending, COARSE_STEP_MS));
        }
        let step = (span / 360).max(if fine { 30_000 } else { COARSE_STEP_MS });
        Some((since, step, bucket(&pts, step)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pt(ts: i64, h: f64, t: f64) -> Point {
        Point { ts, hashrate: [("prl".to_string(), h)].into(), accepted: [("prl".to_string(), ts as f64)].into(), gpu_temp_c: Some(t), ..Default::default() }
    }

    #[test]
    fn buckets_average_and_keep_last_counts() {
        let pts = vec![pt(0, 10.0, 70.0), pt(30_000, 20.0, 80.0), pt(300_000, 5.0, 60.0)];
        let b = bucket(&pts, 300_000);
        assert_eq!(b.len(), 2);
        assert_eq!(b[0].hashrate["prl"], 15.0);
        assert_eq!(b[0].gpu_temp_c, Some(75.0));
        assert_eq!(b[0].accepted["prl"], 30_000.0);
        assert_eq!(b[1].ts, 300_000);
    }

    #[test]
    fn file_roundtrip_skips_garbage() {
        let dir = std::env::temp_dir().join(format!("ao-miner-hist-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("h.jsonl");
        let _ = std::fs::remove_file(&f);
        append(&f, &[pt(1, 1.0, 1.0)]).unwrap();
        std::fs::OpenOptions::new().append(true).open(&f).unwrap().write_all(b"\0\0garbage\n").unwrap();
        append(&f, &[pt(2, 2.0, 2.0)]).unwrap();
        assert_eq!(read(&f, 0).len(), 2);
        prune(&f, 2).unwrap();
        assert_eq!(read(&f, 0).len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
