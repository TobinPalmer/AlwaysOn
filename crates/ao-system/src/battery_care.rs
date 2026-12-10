//! Battery care: capacity history (own daily samples merged with the Windows battery report) and
//! "charge to 100 % once" (travel mode). Charge-once raises the charge limit to 100 % and puts the
//! previous limit back after an unplug that follows charging, or after `hours`.
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Duration;

use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::get;
use axum::Json;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::battery::BatteryInfo;
use crate::platform;
use crate::util::{blocking, load_json, now_ms, round, save_json};

const DAY_MS: i64 = 86_400_000;
const SAMPLE_EVERY_MS: i64 = 60_000;
const STATS_DAYS: usize = 30;
const MAX_POINTS: usize = 2000;
/// Points served by `/battery/health-history` (thinned evenly, newest always kept).
const SERVE_POINTS: usize = 120;
const REPORT_EVERY_MS: i64 = DAY_MS;

// ───────────────────────────── health history ─────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HealthPoint {
    pub ts: i64,
    pub full_wh: f64,
    pub design_wh: f64,
    pub cycles: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
struct DayStats {
    samples: u32,
    plugged: u32,
    at_full: u32,
    temp_sum: f64,
    temp_n: u32,
    temp_max: Option<f64>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Store {
    points: Vec<HealthPoint>,
    /// Local date `YYYY-MM-DD` → usage counters (one sample per minute).
    days: BTreeMap<String, DayStats>,
    last_sample_ms: i64,
    /// When the battery last went from ≤ 5 % to full (a full calibration cycle).
    last_calibrated_ms: Option<i64>,
    low_seen_ms: Option<i64>,
    #[serde(skip)]
    dirty: u32,
}

/// Parsed `powercfg /batteryreport /xml`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct BatteryReport {
    pub scan_ms: Option<i64>,
    pub chemistry: Option<String>,
    pub serial: Option<String>,
    pub manufacturer: Option<String>,
    pub points: Vec<HealthPoint>,
}

static STORE: Lazy<Mutex<Store>> = Lazy::new(Default::default);
static STORE_PATH: Lazy<Mutex<Option<PathBuf>>> = Lazy::new(Default::default);
static REPORT: Lazy<Mutex<Option<(i64, BatteryReport)>>> = Lazy::new(Default::default);

fn local_date(ts: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ts)
        .map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

fn save_store(s: &Store) {
    if let Some(p) = STORE_PATH.lock().clone() {
        save_json(&p, s);
    }
}

/// Record one battery sample (rate-limited to one per minute).
fn record(store: &mut Store, b: &BatteryInfo, ts: i64) -> bool {
    if ts - store.last_sample_ms < SAMPLE_EVERY_MS {
        return false;
    }
    store.last_sample_ms = ts;
    let date = local_date(ts);
    let d = store.days.entry(date.clone()).or_default();
    d.samples += 1;
    if b.plugged {
        d.plugged += 1;
    }
    if b.percent >= 98.0 {
        d.at_full += 1;
    }
    if let Some(t) = b.temp_c.filter(|t| t.is_finite() && *t > -20.0 && *t < 100.0) {
        d.temp_sum += t;
        d.temp_n += 1;
        d.temp_max = Some(d.temp_max.map_or(t, |m: f64| m.max(t)));
    }
    while store.days.len() > STATS_DAYS + 1 {
        let first = store.days.keys().next().cloned();
        if let Some(k) = first {
            store.days.remove(&k);
        }
    }
    // Calibration: a discharge to ≤ 5 % followed by a charge to ≥ 99 %.
    if b.percent <= 5.0 {
        store.low_seen_ms = Some(ts);
    } else if b.percent >= 99.0 && store.low_seen_ms.is_some() {
        store.low_seen_ms = None;
        store.last_calibrated_ms = Some(ts);
    }
    if let (Some(full), Some(design)) = (b.full_wh, b.design_wh) {
        let p = HealthPoint { ts, full_wh: full, design_wh: design, cycles: b.cycles };
        match store.points.last_mut() {
            Some(last) if local_date(last.ts) == date => *last = p,
            _ => store.points.push(p),
        }
        if store.points.len() > MAX_POINTS {
            let n = store.points.len() - MAX_POINTS;
            store.points.drain(..n);
        }
    }
    true
}

fn stats(days: &BTreeMap<String, DayStats>) -> Value {
    let recent: Vec<&DayStats> = days.values().rev().take(STATS_DAYS).collect();
    let samples: u32 = recent.iter().map(|d| d.samples).sum();
    let pct = |n: u32| (samples > 0).then(|| round(n as f64 * 100.0 / samples as f64, 0));
    let temp_n: u32 = recent.iter().map(|d| d.temp_n).sum();
    let temp_sum: f64 = recent.iter().map(|d| d.temp_sum).sum();
    json!({
        "window_days": STATS_DAYS,
        "days_recorded": recent.len(),
        "samples": samples,
        "docked_pct": pct(recent.iter().map(|d| d.plugged).sum()),
        "time_at_full_pct": pct(recent.iter().map(|d| d.at_full).sum()),
        "avg_temp_c": (temp_n > 0).then(|| round(temp_sum / temp_n as f64, 0)),
        "peak_temp_c": recent.iter().filter_map(|d| d.temp_max).reduce(f64::max).map(|t| round(t, 0)),
    })
}

/// Merge report history with own samples (own samples win on the same local date), sorted by time.
pub fn merge_points(report: &[HealthPoint], own: &[HealthPoint]) -> Vec<HealthPoint> {
    let mut by_day: BTreeMap<String, HealthPoint> = BTreeMap::new();
    for p in report.iter().chain(own.iter()) {
        by_day.insert(local_date(p.ts), p.clone());
    }
    let mut v: Vec<HealthPoint> = by_day.into_values().collect();
    v.sort_by_key(|p| p.ts);
    v
}

/// Evenly thin to at most `n` points, always keeping the first and last.
pub fn thin<T: Clone>(v: &[T], n: usize) -> Vec<T> {
    if v.len() <= n || n < 2 {
        return v.to_vec();
    }
    let step = (v.len() - 1) as f64 / (n - 1) as f64;
    (0..n).map(|i| v[((i as f64 * step).round() as usize).min(v.len() - 1)].clone()).collect()
}

fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"([A-Za-z]+)="([^"]*)""#).unwrap());
    RE.captures_iter(tag).find(|c| &c[1] == name).map(|c| c.get(2).unwrap().as_str())
}

fn element<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&format!("</{name}>"))? + start;
    let v = xml[start..end].trim();
    (!v.is_empty()).then_some(v)
}

fn parse_report_time(utc: Option<&str>, local: Option<&str>) -> Option<i64> {
    if let Some(t) = utc.and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()) {
        return Some(t.timestamp_millis());
    }
    let n = chrono::NaiveDateTime::parse_from_str(local?, "%Y-%m-%dT%H:%M:%S").ok()?;
    n.and_local_timezone(chrono::Local).earliest().map(|d| d.timestamp_millis())
}

/// Parse the XML written by `powercfg /batteryreport /xml` (capacities are mWh).
pub fn parse_battery_report(xml: &str) -> BatteryReport {
    static ENTRY: Lazy<Regex> = Lazy::new(|| Regex::new(r"<HistoryEntry\b[^>]*>").unwrap());
    let batt = element(xml, "Battery").unwrap_or("");
    let mut points = vec![];
    for m in ENTRY.find_iter(xml) {
        let tag = m.as_str();
        let num = |n: &str| attr(tag, n).and_then(|v| v.trim().parse::<f64>().ok()).filter(|v| *v > 0.0);
        let (Some(full), Some(design)) = (num("FullChargeCapacity"), num("DesignCapacity")) else { continue };
        let Some(ts) = parse_report_time(attr(tag, "StartDate"), attr(tag, "LocalStartDate")) else { continue };
        points.push(HealthPoint {
            ts,
            full_wh: round(full / 1000.0, 1),
            design_wh: round(design / 1000.0, 1),
            cycles: num("CycleCount").map(|c| c as u32),
        });
    }
    points.sort_by_key(|p| p.ts);
    BatteryReport {
        scan_ms: parse_report_time(element(xml, "ScanTime"), element(xml, "LocalScanTime")),
        chemistry: element(batt, "Chemistry").map(str::to_string),
        serial: element(batt, "SerialNumber").map(str::to_string),
        manufacturer: element(batt, "Manufacturer").map(str::to_string),
        points,
    }
}

async fn report(ctx: &Ctx) -> Option<BatteryReport> {
    let now = now_ms();
    if let Some((at, r)) = REPORT.lock().clone() {
        if now - at < REPORT_EVERY_MS {
            return Some(r);
        }
    }
    let dir = ctx.paths().sub("system");
    let r = platform::battery_report(&dir).await.map(|xml| parse_battery_report(&xml));
    // Cache misses too, so a failing powercfg isn't retried on every request.
    *REPORT.lock() = Some((now, r.clone().unwrap_or_default()));
    r
}

async fn health_history(ctx: &Ctx) -> Result<Value, ApiError> {
    let live = blocking(|| Ok(crate::battery::read())).await?;
    let rep = report(ctx).await.unwrap_or_default();
    let (own, days, calibrated) = {
        let s = STORE.lock();
        (s.points.clone(), s.days.clone(), s.last_calibrated_ms)
    };
    if live.is_none() && own.is_empty() && rep.points.is_empty() {
        return Err(ApiError::unsupported("battery"));
    }
    let mut points = merge_points(&rep.points, &own);
    if let Some(b) = &live {
        if let (Some(full), Some(design)) = (b.full_wh, b.design_wh) {
            let now = now_ms();
            points.retain(|p| local_date(p.ts) != local_date(now));
            points.push(HealthPoint { ts: now, full_wh: full, design_wh: design, cycles: b.cycles });
        }
    }
    let (chem, serial) = blocking(|| Ok(crate::battery::pack_info())).await.unwrap_or_default();
    Ok(json!({
        "points": thin(&points, SERVE_POINTS),
        "last_calibrated_ms": calibrated,
        "report_ms": rep.scan_ms,
        "stats": stats(&days),
        "pack": {
            "chemistry": rep.chemistry.or(chem),
            "serial": rep.serial.or(serial),
        },
        "source": if rep.points.is_empty() { "samples" } else { "battery_report+samples" },
    }))
}

// ───────────────────────────── charge to 100 % once ─────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ChargeOnce {
    pub active: bool,
    pub previous: Option<u8>,
    pub until_ms: Option<i64>,
    pub started_ms: Option<i64>,
    pub revert: &'static str,
    #[serde(skip)]
    seen_plugged: bool,
}

impl Default for ChargeOnce {
    fn default() -> Self {
        Self { active: false, previous: None, until_ms: None, started_ms: None, revert: "unplug_or_time", seen_plugged: true }
    }
}

#[derive(Serialize, Deserialize, Default)]
struct OnceFile {
    active: bool,
    previous: Option<u8>,
    until_ms: Option<i64>,
    started_ms: Option<i64>,
    seen_plugged: bool,
}

static ONCE: Lazy<Mutex<ChargeOnce>> = Lazy::new(Default::default);
static ONCE_LOCK: Lazy<tokio::sync::Mutex<()>> = Lazy::new(|| tokio::sync::Mutex::new(()));

fn once_path(ctx: &Ctx) -> PathBuf {
    ctx.paths().sub("system").join("charge-once.json")
}

fn save_once(ctx: &Ctx, o: &ChargeOnce) {
    save_json(
        &once_path(ctx),
        &OnceFile { active: o.active, previous: o.previous, until_ms: o.until_ms, started_ms: o.started_ms, seen_plugged: o.seen_plugged },
    );
}

/// Current charge-once state (also embedded in the `perf` payload as `charge_once`).
pub fn once_state() -> ChargeOnce {
    ONCE.lock().clone()
}

fn publish_once(ctx: &Ctx) {
    ctx.hub().publish("perf.charge_once", once_state());
}

/// The limit was set by hand: travel mode is over (keep the new limit).
pub fn on_manual_limit(ctx: &Ctx) {
    let was = {
        let mut o = ONCE.lock();
        let was = o.active;
        if was {
            *o = ChargeOnce::default();
        }
        was
    };
    if was {
        save_once(ctx, &ChargeOnce::default());
        publish_once(ctx);
    }
}

/// What the periodic check should do.
#[derive(Debug, PartialEq)]
pub enum OnceStep {
    Nothing,
    /// Remember that the PC has been plugged in since travel mode started.
    SeenPlugged,
    /// The limit changed elsewhere: drop the state without restoring.
    Drop,
    /// Put `previous` back, with this reason.
    Revert(&'static str),
}

pub fn once_step(o: &ChargeOnce, current_limit: Option<u8>, plugged: Option<bool>, now: i64) -> OnceStep {
    if !o.active {
        return OnceStep::Nothing;
    }
    if current_limit.is_some_and(|l| l != 100) {
        return OnceStep::Drop;
    }
    if o.until_ms.is_some_and(|u| now >= u) {
        return OnceStep::Revert("time");
    }
    match plugged {
        Some(false) if o.seen_plugged => OnceStep::Revert("unplugged"),
        Some(true) if !o.seen_plugged => OnceStep::SeenPlugged,
        _ => OnceStep::Nothing,
    }
}

async fn revert_once(ctx: &Ctx, reason: &str) -> Result<(), ApiError> {
    let prev = ONCE.lock().previous;
    if let Some(prev) = prev {
        crate::perf::write_charge_limit(ctx, prev, Some(format!("Charge limit back to {prev}% ({reason})"))).await?;
    }
    *ONCE.lock() = ChargeOnce::default();
    save_once(ctx, &ChargeOnce::default());
    publish_once(ctx);
    crate::perf::publish(ctx).await;
    Ok(())
}

async fn start_once(ctx: &Ctx, hours: f64) -> Result<Value, ApiError> {
    if !(1.0..=48.0).contains(&hours) {
        return Err(ApiError::bad("hours must be 1-48"));
    }
    if !crate::perf::charge_limit_ok() {
        return Err(ApiError::unsupported("battery charge limit"));
    }
    let _g = ONCE_LOCK.lock().await;
    let current = crate::perf::current_charge_limit(ctx);
    let plugged = blocking(|| Ok(crate::battery::read())).await?.map(|b| b.plugged).unwrap_or(true);
    let (already, prev) = {
        let o = ONCE.lock();
        (o.active, o.previous)
    };
    let previous = if already { prev } else { current.filter(|l| *l < 100) };
    let Some(previous) = previous else {
        return Err(ApiError::bad("the charge limit is already 100%"));
    };
    let now = now_ms();
    let until = now + (hours * 3_600_000.0) as i64;
    crate::perf::write_charge_limit(ctx, 100, Some(format!("Charging to 100% once (back to {previous}% after unplugging or in {hours} h)")))
        .await?;
    let o = ChargeOnce { active: true, previous: Some(previous), until_ms: Some(until), started_ms: Some(now), seen_plugged: plugged, ..Default::default() };
    *ONCE.lock() = o.clone();
    save_once(ctx, &o);
    publish_once(ctx);
    Ok(crate::perf::publish(ctx).await)
}

async fn cancel_once(ctx: &Ctx) -> Result<Value, ApiError> {
    let _g = ONCE_LOCK.lock().await;
    if ONCE.lock().active {
        revert_once(ctx, "cancelled").await?;
    }
    Ok(crate::perf::publish(ctx).await)
}

// ───────────────────────────── routes / loop ─────────────────────────────

#[derive(Deserialize)]
struct OnceBody {
    hours: Option<f64>,
}

async fn once_get() -> Json<ChargeOnce> {
    Json(once_state())
}

async fn once_post(State(ctx): State<Ctx>, body: Option<Json<OnceBody>>) -> ApiResult<Json<Value>> {
    let hours = body.and_then(|b| b.0.hours).unwrap_or(12.0);
    Ok(Json(start_once(&ctx, hours).await?))
}

async fn once_delete(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(cancel_once(&ctx).await?))
}

async fn history_get(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(health_history(&ctx).await?))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/perf/charge-limit/once", get(once_get).post(once_post).delete(once_delete))
        .route("/battery/health-history", get(history_get))
}

pub fn start(ctx: &Ctx) {
    let path = ctx.paths().sub("system").join("battery-health.json");
    let mut s: Store = load_json(&path).unwrap_or_default();
    s.dirty = 0;
    *STORE.lock() = s;
    *STORE_PATH.lock() = Some(path);
    if let Some(f) = load_json::<OnceFile>(&once_path(ctx)) {
        *ONCE.lock() = ChargeOnce {
            active: f.active,
            previous: f.previous,
            until_ms: f.until_ms,
            started_ms: f.started_ms,
            seen_plugged: f.seen_plugged,
            ..Default::default()
        };
    }
    let a = ctx.actions();
    a.register(
        ao_core::actions::spec("perf.charge_once", "Charge the battery to 100% once (travel mode), then restore the limit")
            .args(json!({"hours": "1-48 (optional, default 12)"})),
        |ctx, v| async move {
            let b: OnceBody = crate::util::args(v)?;
            start_once(&ctx, b.hours.unwrap_or(12.0)).await
        },
    );
    a.register(ao_core::actions::spec("perf.charge_once_cancel", "Stop charging to 100% and restore the charge limit"), |ctx, _v| async move {
        cancel_once(&ctx).await
    });

    let ctx = ctx.clone();
    tokio::spawn(async move {
        loop {
            let active = ONCE.lock().active;
            let due = now_ms() - STORE.lock().last_sample_ms >= SAMPLE_EVERY_MS;
            if active || due {
                let b = tokio::task::spawn_blocking(crate::battery::read).await.ok().flatten();
                let now = now_ms();
                if let Some(b) = &b {
                    let mut s = STORE.lock();
                    if record(&mut s, b, now) {
                        s.dirty += 1;
                        if s.dirty >= 10 {
                            s.dirty = 0;
                            save_store(&s);
                        }
                    }
                }
                if active {
                    let _g = ONCE_LOCK.lock().await;
                    let limit = crate::perf::current_charge_limit(&ctx);
                    let step = once_step(&once_state(), limit, b.as_ref().map(|b| b.plugged), now);
                    match step {
                        OnceStep::Nothing => {}
                        OnceStep::SeenPlugged => {
                            ONCE.lock().seen_plugged = true;
                            save_once(&ctx, &once_state());
                        }
                        OnceStep::Drop => on_manual_limit(&ctx),
                        OnceStep::Revert(why) => {
                            let reason = if why == "time" { "time's up" } else { "unplugged after charging" };
                            if let Err(e) = revert_once(&ctx, reason).await {
                                tracing::warn!("charge-once revert failed: {e}");
                            }
                        }
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(if active { 5 } else { 15 })).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPORT_XML: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<BatteryReport xmlns="http://schemas.microsoft.com/battery/2012">
  <ReportInformation><ReportVersion>1</ReportVersion><ScanTime>2025-03-04T18:20:11Z</ScanTime><LocalScanTime>2025-03-04T10:20:11</LocalScanTime></ReportInformation>
  <Batteries><Battery><Id>ASUS Battery</Id><Manufacturer>ASUSTeK</Manufacturer><SerialNumber>0B2C-4417</SerialNumber><ManufactureDate /><Chemistry>LIon</Chemistry><LongTerm>1</LongTerm><DesignCapacity>90000</DesignCapacity><FullChargeCapacity>84600</FullChargeCapacity><CycleCount>87</CycleCount></Battery></Batteries>
  <History>
    <HistoryEntry LocalStartDate="2025-01-06T00:00:00" LocalEndDate="2025-01-13T00:00:00" StartDate="2025-01-06T08:00:00Z" EndDate="2025-01-13T08:00:00Z" DesignCapacity="90000" FullChargeCapacity="89100" CycleCount="12" />
    <HistoryEntry LocalStartDate="2025-01-13T00:00:00" StartDate="2025-01-13T08:00:00Z" DesignCapacity="90000" FullChargeCapacity="0" CycleCount="13" />
    <HistoryEntry LocalStartDate="2025-02-03T00:00:00" StartDate="2025-02-03T08:00:00Z" DesignCapacity="90000" FullChargeCapacity="87250" CycleCount="30" />
  </History>
</BatteryReport>"#;

    #[test]
    fn battery_report() {
        let r = parse_battery_report(REPORT_XML);
        assert_eq!(r.chemistry.as_deref(), Some("LIon"));
        assert_eq!(r.serial.as_deref(), Some("0B2C-4417"));
        assert_eq!(r.scan_ms, Some(chrono::DateTime::parse_from_rfc3339("2025-03-04T18:20:11Z").unwrap().timestamp_millis()));
        assert_eq!(r.points.len(), 2);
        assert_eq!(r.points[0].full_wh, 89.1);
        assert_eq!(r.points[0].design_wh, 90.0);
        assert_eq!(r.points[1].cycles, Some(30));
    }

    #[test]
    fn thin_and_merge() {
        let v: Vec<i32> = (0..10).collect();
        assert_eq!(thin(&v, 4), vec![0, 3, 6, 9]);
        assert_eq!(thin(&v, 20).len(), 10);
        let p = |ts: i64, f: f64| HealthPoint { ts, full_wh: f, design_wh: 90.0, cycles: None };
        let m = merge_points(&[p(0, 89.0), p(10 * DAY_MS, 88.0)], &[p(10 * DAY_MS + 1000, 87.5), p(20 * DAY_MS, 87.0)]);
        assert_eq!(m.len(), 3);
        assert_eq!(m[1].full_wh, 87.5);
    }

    #[test]
    fn records_daily_points_and_stats() {
        let mut s = Store::default();
        let b = BatteryInfo { percent: 99.0, plugged: true, full_wh: Some(80.0), design_wh: Some(90.0), temp_c: Some(30.0), ..Default::default() };
        let t0 = 1_700_000_000_000;
        assert!(record(&mut s, &b, t0));
        assert!(!record(&mut s, &b, t0 + 1000));
        let b2 = BatteryInfo { percent: 50.0, plugged: false, temp_c: Some(40.0), ..b.clone() };
        assert!(record(&mut s, &b2, t0 + 61_000));
        assert_eq!(s.points.len(), 1);
        let st = stats(&s.days);
        assert_eq!(st["docked_pct"], 50.0);
        assert_eq!(st["time_at_full_pct"], 50.0);
        assert_eq!(st["avg_temp_c"], 35.0);
        assert_eq!(st["peak_temp_c"], 40.0);
        // calibration: low then full
        let low = BatteryInfo { percent: 4.0, ..b.clone() };
        record(&mut s, &low, t0 + 200_000);
        record(&mut s, &b, t0 + 400_000);
        assert_eq!(s.last_calibrated_ms, Some(t0 + 400_000));
    }

    #[test]
    fn once_transitions() {
        let mut o = ChargeOnce { active: true, previous: Some(80), until_ms: Some(1000), started_ms: Some(0), seen_plugged: false, ..Default::default() };
        assert_eq!(once_step(&o, Some(100), Some(false), 10), OnceStep::Nothing);
        assert_eq!(once_step(&o, Some(100), Some(true), 10), OnceStep::SeenPlugged);
        o.seen_plugged = true;
        assert_eq!(once_step(&o, Some(100), Some(false), 10), OnceStep::Revert("unplugged"));
        assert_eq!(once_step(&o, Some(100), Some(true), 1000), OnceStep::Revert("time"));
        assert_eq!(once_step(&o, Some(80), Some(true), 10), OnceStep::Drop);
        assert_eq!(once_step(&ChargeOnce::default(), Some(80), None, 10), OnceStep::Nothing);
    }
}
