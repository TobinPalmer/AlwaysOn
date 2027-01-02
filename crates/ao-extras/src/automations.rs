//! Automations engine: triggers (schedule, metric threshold, hub event, power source) + optional
//! conditions → a list of actions. Persisted in `<data>/automations.json`; topic `automations`.
mod workflow;
use crate::steps::{self, failure_detail, run_steps, step, RunResult, Step};
use ao_core::actions::spec;
use ao_core::hub::Hub;
use ao_core::timeline::Level;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::Json;
use chrono::{Datelike, Local, Timelike};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

// ---------------------------------------------------------------- model

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum Op {
    #[serde(rename = ">")]
    Gt,
    #[serde(rename = ">=")]
    Ge,
    #[serde(rename = "<")]
    Lt,
    #[serde(rename = "<=")]
    Le,
    #[serde(rename = "==")]
    Eq,
    #[serde(rename = "!=")]
    Ne,
    /// Case-insensitive substring (strings) or membership (arrays).
    #[serde(rename = "contains")]
    Contains,
}

impl Op {
    fn sym(self) -> &'static str {
        match self {
            Op::Gt => ">",
            Op::Ge => ">=",
            Op::Lt => "<",
            Op::Le => "<=",
            Op::Eq => "==",
            Op::Ne => "!=",
            Op::Contains => "contains",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PowerOn {
    /// Switched to battery.
    Battery,
    /// Plugged in.
    Plugged,
    /// Either transition.
    Change,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CalEdge {
    #[default]
    Start,
    End,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Trigger {
    /// `cron` (5 fields, local time) or `time` "HH:MM" with optional `weekdays` ["mon",…].
    Schedule {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cron: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        time: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        weekdays: Vec<String>,
        /// One-shot: only on this local date (`YYYY-MM-DD`). The automation disables itself after it runs.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        date: Option<String>,
        /// Disable after the first automatic run (implied by `date`).
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        once: bool,
    },
    /// `offset_min` around the start/end of calendar events (topic `calendar`; negative = before).
    /// Fires once per event and edge; `video_only` = events with a meeting link; `skip_ids` = event ids to skip.
    Calendar {
        #[serde(default)]
        edge: CalEdge,
        #[serde(default)]
        offset_min: i64,
        #[serde(default)]
        video_only: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        skip_ids: Vec<String>,
    },
    /// Hub topic path (e.g. `system.gpu.0.temp_c`) compared to `value`, held for `for_s` seconds.
    /// Fires once per crossing.
    Metric {
        path: String,
        op: Op,
        value: Value,
        #[serde(default)]
        for_s: u64,
    },
    /// Any message on `topic` (`*` suffix wildcard). For `timeline`/`alert`, filter by `level`/`source`;
    /// `contains` matches the JSON payload text (case-insensitive).
    Event {
        topic: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        level: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        contains: Option<String>,
    },
    /// Power source change (from the `system.battery.state` metric).
    Power { on: PowerOn },
    /// Only run manually / from other automations' actions.
    Manual,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Condition {
    Metric { path: String, op: Op, value: Value },
    /// Local time window "HH:MM"–"HH:MM" (may wrap midnight) and optional weekdays.
    Time {
        from: String,
        to: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        weekdays: Vec<String>,
    },
    Power { on: PowerOn },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Automation {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub enabled: bool,
    pub trigger: Trigger,
    #[serde(default)]
    pub conditions: Vec<Condition>,
    #[serde(default)]
    pub actions: Vec<Step>,
    /// Minimum seconds between automatic runs.
    #[serde(default = "default_cooldown")]
    pub cooldown_s: u64,
    /// Allow actions marked dangerous (lock, upgrade all…).
    #[serde(default)]
    pub allow_dangerous: bool,
    /// Also send an `alert` to the phone when it runs.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub notify: bool,
    /// Template id this was created from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
    #[serde(default)]
    pub created_ms: i64,
    #[serde(default)]
    pub updated_ms: i64,
    #[serde(default)]
    pub last_run_ms: Option<i64>,
    #[serde(default)]
    pub last_result: Option<RunResult>,
    #[serde(default)]
    pub run_count: u64,
}

fn default_cooldown() -> u64 {
    60
}

// ---------------------------------------------------------------- templates

fn tpl(id: &str, name: &str, desc: &str, trigger: Trigger, actions: Vec<Step>, cooldown_s: u64, allow_dangerous: bool) -> Automation {
    Automation {
        id: String::new(),
        name: name.into(),
        description: Some(desc.into()),
        enabled: false,
        trigger,
        conditions: vec![],
        actions,
        cooldown_s,
        allow_dangerous,
        notify: false,
        template: Some(id.into()),
        created_ms: 0,
        updated_ms: 0,
        last_run_ms: None,
        last_result: None,
        run_count: 0,
    }
}

// This record lives only in automation run history. No network or account store access.
fn insomnia_demo() -> Value {
    let id = uuid::Uuid::new_v4().simple().to_string();
    json!({"demo": true, "id": id, "email": format!("cookie-{}@example.invalid", &id[..12]), "created_ms": now_ms()})
}

pub fn templates() -> Vec<Automation> {
    let mut low_batt = tpl(
        "low-battery",
        "Alert at 15% battery",
        "Sends an alert when the battery drops to 15% while unplugged.",
        Trigger::Metric { path: "system.battery.percent".into(), op: Op::Le, value: json!(15), for_s: 0 },
        vec![step("alert.send", json!({"title": "Battery low", "body": "The PC battery is at 15% or less.", "level": "warning"}))],
        1800,
        false,
    );
    low_batt.conditions.push(Condition::Power { on: PowerOn::Battery });
    vec![
        low_batt,
        tpl(
            "insomnia-demo",
            "Insomnia Cookies · Local demo",
            "Create a sample account in run history every morning. No live signup, SMS or charges.",
            Trigger::Schedule { cron: None, time: Some("06:00".into()), weekdays: vec![], date: None, once: false },
            vec![step("insomnia.demo", json!({}))],
            60,
            false,
        ),
        tpl(
            "pause-mining-on-battery",
            "Pause mining when on battery",
            "Stops the miner as soon as the laptop is unplugged.",
            Trigger::Power { on: PowerOn::Battery },
            vec![step("miner.stop", json!({}))],
            30,
            false,
        ),
        tpl(
            "silent-on-battery",
            "Silent mode on battery",
            "Switches to the silent performance profile when the laptop is unplugged.",
            Trigger::Power { on: PowerOn::Battery },
            vec![step("perf.set_mode", json!({"mode": "silent"}))],
            30,
            false,
        ),
        tpl(
            "gpu-hot",
            "Notify me when GPU > 85°C",
            "Sends an alert when the GPU stays above 85 °C for a minute.",
            Trigger::Metric { path: "system.gpu.0.temp_c".into(), op: Op::Gt, value: json!(85), for_s: 60 },
            vec![step("alert.send", json!({"title": "GPU is running hot", "body": "GPU temperature has been above 85 °C for a minute.", "level": "warning"}))],
            900,
            false,
        ),
        tpl(
            "lock-1am",
            "Lock PC at 1am",
            "Locks the computer every night at 1:00.",
            Trigger::Schedule { cron: None, time: Some("01:00".into()), weekdays: vec![], date: None, once: false },
            vec![step("power.lock", json!({}))],
            60,
            true,
        ),
        tpl(
            "upgrade-sunday",
            "Upgrade packages Sunday 3am",
            "Runs every package manager upgrade (winget, apt, cargo, npm…) on Sunday at 3:00.",
            Trigger::Schedule { cron: Some("0 3 * * sun".into()), time: None, weekdays: vec![], date: None, once: false },
            vec![step("packages.upgrade_all", json!({}))],
            3600,
            true,
        ),
    ]
}

// ---------------------------------------------------------------- cron

/// Parsed 5-field cron expression (minute hour day-of-month month day-of-week), local time.
#[derive(Debug, Clone)]
pub struct Cron {
    min: u64,
    hour: u32,
    dom: u32,
    mon: u16,
    dow: u8,
    dom_any: bool,
    dow_any: bool,
}

fn name_num(s: &str, names: &[&str], base: u32) -> Option<u32> {
    let l = s.to_ascii_lowercase();
    names.iter().position(|n| l.starts_with(n)).map(|i| i as u32 + base).or_else(|| s.parse().ok())
}

const DOW: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MON: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

fn field(s: &str, lo: u32, hi: u32, names: &[&str], name_base: u32) -> Result<(u64, bool), String> {
    let mut bits = 0u64;
    let any = s == "*" || s == "?";
    for part in s.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((r, st)) => (r, st.parse::<u32>().map_err(|_| format!("bad step in {part}"))?.max(1)),
            None => (part, 1),
        };
        let (a, b) = if range == "*" || range == "?" {
            (lo, hi)
        } else if let Some((x, y)) = range.split_once('-') {
            (name_num(x, names, name_base).ok_or(format!("bad value {x}"))?, name_num(y, names, name_base).ok_or(format!("bad value {y}"))?)
        } else {
            let v = name_num(range, names, name_base).ok_or(format!("bad value {range}"))?;
            (v, if part.contains('/') { hi } else { v })
        };
        if a < lo || b > hi || a > b {
            return Err(format!("{part} out of range {lo}-{hi}"));
        }
        let mut v = a;
        while v <= b {
            bits |= 1 << v;
            v += step;
        }
    }
    Ok((bits, any))
}

impl Cron {
    pub fn parse(s: &str) -> Result<Cron, String> {
        let f: Vec<&str> = s.split_whitespace().collect();
        if f.len() != 5 {
            return Err("cron needs 5 fields: minute hour day-of-month month day-of-week".into());
        }
        let (min, _) = field(f[0], 0, 59, &[], 0)?;
        let (hour, _) = field(f[1], 0, 23, &[], 0)?;
        let (dom, dom_any) = field(f[2], 1, 31, &[], 0)?;
        let (mon, _) = field(f[3], 1, 12, &MON, 1)?;
        let (mut dow, dow_any) = field(f[4], 0, 7, &DOW, 0)?;
        if dow & (1 << 7) != 0 {
            dow |= 1;
        }
        Ok(Cron { min, hour: hour as u32, dom: dom as u32, mon: mon as u16, dow: dow as u8, dom_any, dow_any })
    }

    pub fn matches<T: Datelike + Timelike>(&self, t: &T) -> bool {
        let day_ok = {
            let d = self.dom & (1 << t.day()) != 0;
            let w = self.dow & (1 << t.weekday().num_days_from_sunday()) != 0;
            match (self.dom_any, self.dow_any) {
                (true, true) => true,
                (false, true) => d,
                (true, false) => w,
                (false, false) => d || w,
            }
        };
        self.min & (1 << t.minute()) != 0 && self.hour & (1 << t.hour()) != 0 && self.mon & (1 << t.month()) != 0 && day_ok
    }
}

fn parse_hm(s: &str) -> Option<u32> {
    let (h, m) = s.trim().split_once(':')?;
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

fn weekday_ok<T: Datelike>(days: &[String], t: &T) -> bool {
    days.is_empty() || {
        let today = DOW[t.weekday().num_days_from_sunday() as usize];
        days.iter().any(|d| d.to_ascii_lowercase().starts_with(today) || d.parse::<u32>().ok() == Some(t.weekday().num_days_from_sunday()))
    }
}

fn parse_date(d: &str) -> Option<chrono::NaiveDate> {
    chrono::NaiveDate::parse_from_str(d.trim(), "%Y-%m-%d").ok()
}

/// Runs at most once (a `date`-pinned or `once` schedule).
pub fn one_shot(t: &Trigger) -> bool {
    matches!(t, Trigger::Schedule { once: true, .. } | Trigger::Schedule { date: Some(_), .. })
}

fn schedule_matches<T: Datelike + Timelike>(trig: &Trigger, t: &T) -> bool {
    if let Trigger::Schedule { date: Some(d), .. } = trig {
        if parse_date(d).map(|d| (d.year(), d.month(), d.day())) != Some((t.year(), t.month(), t.day())) {
            return false;
        }
    }
    match trig {
        Trigger::Schedule { cron: Some(c), .. } => Cron::parse(c).map(|c| c.matches(t)).unwrap_or(false),
        Trigger::Schedule { time: Some(tm), weekdays, .. } => {
            parse_hm(tm) == Some(t.hour() * 60 + t.minute()) && weekday_ok(weekdays, t)
        }
        _ => false,
    }
}

// ---------------------------------------------------------------- metric paths

fn navigate<'a>(mut v: &'a Value, parts: &[&str]) -> Option<&'a Value> {
    for p in parts {
        v = match v {
            Value::Object(m) => m.get(*p)?,
            Value::Array(a) => a.get(p.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(v)
}

/// Resolve `topic.path.to.value` against the hub cache, longest topic prefix first
/// (topics may contain dots, e.g. `usage.ai`).
pub fn resolve(hub: &Hub, path: &str) -> Option<Value> {
    let parts: Vec<&str> = path.split('.').collect();
    for i in (1..=parts.len()).rev() {
        if let Some(v) = hub.latest(&parts[..i].join(".")) {
            return navigate(&v, &parts[i..]).cloned();
        }
    }
    None
}

/// Resolve `path` against a specific topic's payload (when that topic just changed).
fn resolve_in(topic: &str, data: &Value, path: &str) -> Option<Option<Value>> {
    let rest = path.strip_prefix(topic)?;
    if rest.is_empty() {
        return Some(Some(data.clone()));
    }
    let rest = rest.strip_prefix('.')?;
    let parts: Vec<&str> = rest.split('.').collect();
    Some(navigate(data, &parts).cloned())
}

fn as_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

pub fn compare(actual: &Value, op: Op, target: &Value) -> bool {
    if op == Op::Contains {
        let s = |v: &Value| v.as_str().map(|s| s.to_lowercase()).unwrap_or_else(|| v.to_string().to_lowercase());
        return match actual {
            Value::Array(a) => a.iter().any(|x| x == target || s(x) == s(target)),
            Value::Null => false,
            _ => s(actual).contains(&s(target)),
        };
    }
    if let (Some(a), Some(b)) = (as_f64(actual), as_f64(target)) {
        return match op {
            Op::Gt => a > b,
            Op::Ge => a >= b,
            Op::Lt => a < b,
            Op::Le => a <= b,
            Op::Eq => (a - b).abs() < 1e-9,
            Op::Ne => (a - b).abs() >= 1e-9,
            Op::Contains => unreachable!(),
        };
    }
    let s = |v: &Value| v.as_str().map(|s| s.to_ascii_lowercase()).unwrap_or_else(|| v.to_string());
    match op {
        Op::Eq => s(actual) == s(target),
        Op::Ne => s(actual) != s(target),
        _ => false,
    }
}

/// On AC power? `None` when the machine has no battery info.
fn plugged(system: &Value) -> Option<bool> {
    let st = system["battery"]["state"].as_str()?;
    Some(st != "discharging" && st != "empty")
}

fn short(v: &Value) -> String {
    match v {
        Value::Number(n) => n.as_f64().map(|f| if f.fract() == 0.0 { format!("{f:.0}") } else { format!("{f:.1}") }).unwrap_or_default(),
        Value::String(s) => s.clone(),
        o => o.to_string(),
    }
}

// ---------------------------------------------------------------- state

#[derive(Default)]
struct Runtime {
    metric_since: Option<i64>,
    metric_fired: bool,
    last_minute: i64,
    running: bool,
    /// Calendar trigger: `event id|edge ms` already fired → edge ms (pruned after a day).
    cal_fired: HashMap<String, i64>,
}

struct St {
    list: Mutex<Vec<Automation>>,
    rt: Mutex<HashMap<String, Runtime>>,
    last_plugged: Mutex<Option<bool>>,
    file: PathBuf,
    /// Recent run results per automation id, newest last (persisted to `automation_runs.json`).
    runs: Mutex<HashMap<String, Vec<RunResult>>>,
    runs_file: PathBuf,
}

/// Runs kept per automation.
const RUNS_KEEP: usize = 50;

fn push_run(runs: &mut HashMap<String, Vec<RunResult>>, id: &str, r: RunResult) {
    let v = runs.entry(id.to_string()).or_default();
    v.push(r);
    if v.len() > RUNS_KEEP {
        let extra = v.len() - RUNS_KEEP;
        v.drain(..extra);
    }
}

fn save_runs(s: &St) {
    let runs = s.runs.lock().clone();
    if let Err(e) = steps::save_json(&s.runs_file, &runs) {
        tracing::warn!("automations: saving run history failed: {e}");
    }
}

static STATE: OnceLock<Arc<St>> = OnceLock::new();

// ---------------------------------------------------------------- global pause

/// Global pause: while active the engine never fires automatically (manual runs still work).
/// Persisted to `extras/automation_pause.json`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Pause {
    #[serde(default)]
    pub until_ms: Option<i64>,
    /// `gaming`: until the game that is running (or starts within [`GAME_GRACE_MS`]) exits.
    #[serde(default, rename = "while")]
    pub while_: Option<String>,
    #[serde(default)]
    pub indefinite: bool,
    #[serde(default)]
    pub since_ms: Option<i64>,
    /// A game was seen since the pause began (`while: gaming`).
    #[serde(default)]
    pub game_seen: bool,
    /// Name of the game currently holding the pause.
    #[serde(default)]
    pub game: Option<String>,
}

/// `while: gaming` with no game seen for this long after pausing → resume.
const GAME_GRACE_MS: i64 = 30 * 60_000;

impl Pause {
    pub fn active(&self, now: i64) -> bool {
        self.indefinite || self.while_.is_some() || self.until_ms.is_some_and(|u| u > now)
    }

    /// `{paused, until_ms, while, indefinite, since_ms, game}`; an expired pause reads as unpaused.
    pub fn view(&self, now: i64) -> Value {
        if !self.active(now) {
            return json!({"paused": false, "until_ms": null, "while": null, "indefinite": false, "since_ms": null, "game": null});
        }
        json!({"paused": true, "until_ms": self.until_ms, "while": self.while_, "indefinite": self.indefinite, "since_ms": self.since_ms, "game": self.game})
    }

    /// Build from a PUT body `{until_ms?|minutes?|while?|indefinite?}` (precedence: until_ms/minutes, while, indefinite).
    pub fn from_body(b: &Value, now: i64) -> ApiResult<Pause> {
        let until = b["until_ms"].as_i64().or_else(|| b["minutes"].as_f64().filter(|m| *m > 0.0).map(|m| now + (m * 60_000.0) as i64));
        let wh = b["while"].as_str().filter(|s| !s.is_empty());
        let mut p = Pause { since_ms: Some(now), ..Default::default() };
        if let Some(u) = until {
            if u <= now {
                return Err(ApiError::bad("until_ms must be in the future"));
            }
            p.until_ms = Some(u);
        } else if let Some(w) = wh {
            if w != "gaming" {
                return Err(ApiError::bad("while must be 'gaming'"));
            }
            p.while_ = Some(w.into());
        } else if b["indefinite"].as_bool() == Some(true) {
            p.indefinite = true;
        } else {
            return Err(ApiError::bad("until_ms, while or indefinite is required"));
        }
        Ok(p)
    }
}

static PAUSE: Mutex<Option<Pause>> = Mutex::new(None);

fn pause_file(ctx: &Ctx) -> PathBuf {
    ctx.paths().sub("extras").join("automation_pause.json")
}

pub fn paused() -> bool {
    PAUSE.lock().as_ref().is_some_and(|p| p.active(now_ms()))
}

fn pause_view() -> Value {
    PAUSE.lock().clone().unwrap_or_default().view(now_ms())
}

/// Replace the pause (None = resume), persist, publish and log.
fn set_pause(ctx: &Ctx, p: Option<Pause>, why: Option<&str>) {
    let was = paused();
    *PAUSE.lock() = p.clone();
    let f = pause_file(ctx);
    match &p {
        Some(p) => {
            if let Err(e) = steps::save_json(&f, p) {
                tracing::warn!("automations: saving pause failed: {e}");
            }
        }
        None => {
            let _ = std::fs::remove_file(&f);
        }
    }
    let now = paused();
    if now != was || why.is_some() {
        let title = if now { "Automations paused".to_string() } else { "Automations resumed".to_string() };
        ctx.timeline().info("automations", match why {
            Some(w) => format!("{title} ({w})"),
            None => title,
        });
    }
    if let Some(s) = STATE.get() {
        save_and_publish(ctx, s);
    }
}

fn pause_reason(p: &Pause) -> String {
    if p.indefinite {
        "until resumed".into()
    } else if p.while_.is_some() {
        "while gaming".into()
    } else if let Some(u) = p.until_ms.and_then(chrono::DateTime::from_timestamp_millis) {
        format!("until {}", u.with_timezone(&Local).format("%H:%M"))
    } else {
        "paused".into()
    }
}

/// Clear an expired `until_ms` pause (called every minute).
fn expire_pause(ctx: &Ctx) {
    let expired = PAUSE.lock().as_ref().is_some_and(|p| p.until_ms.is_some() && !p.active(now_ms()));
    if expired {
        set_pause(ctx, None, Some("pause ended"));
    }
}

/// The user's game list: the miner's `rules.pause_processes`.
fn game_patterns(ctx: &Ctx) -> Vec<String> {
    let v = ctx.module_config::<Value>("miner");
    v["rules"]["pause_processes"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}

/// What a `while: gaming` pause should do after a probe.
#[derive(Debug, PartialEq)]
enum GameStep {
    Keep,
    Update(Pause),
    Resume(&'static str),
}

fn game_step(p: &Pause, game: Option<String>, now: i64) -> GameStep {
    match game {
        Some(g) if !p.game_seen || p.game.as_deref() != Some(g.as_str()) => GameStep::Update(Pause { game_seen: true, game: Some(g), ..p.clone() }),
        Some(_) => GameStep::Keep,
        None if p.game_seen => GameStep::Resume("game closed"),
        None if now - p.since_ms.unwrap_or(now) > GAME_GRACE_MS => GameStep::Resume("no game started"),
        None => GameStep::Keep,
    }
}

async fn watch_gaming(ctx: Ctx) {
    loop {
        tokio::time::sleep(Duration::from_secs(20)).await;
        let Some(p) = PAUSE.lock().clone().filter(|p| p.while_.as_deref() == Some("gaming")) else { continue };
        let game = crate::platform::game_running(&game_patterns(&ctx)).await;
        // the pause may have changed while probing
        if PAUSE.lock().as_ref() != Some(&p) {
            continue;
        }
        match game_step(&p, game, now_ms()) {
            GameStep::Keep => {}
            GameStep::Update(np) => set_pause(&ctx, Some(np), None),
            GameStep::Resume(why) => set_pause(&ctx, None, Some(why)),
        }
    }
}

/// Current automations (empty before start).
pub fn list() -> Vec<Automation> {
    STATE.get().map(|s| s.list.lock().clone()).unwrap_or_default()
}

fn st() -> ApiResult<&'static Arc<St>> {
    STATE.get().ok_or_else(|| ApiError::unsupported("automations not started"))
}

fn save_and_publish(ctx: &Ctx, s: &St) {
    let list = s.list.lock().clone();
    if let Err(e) = steps::save_json(&s.file, &list) {
        tracing::warn!("automations: save failed: {e}");
    }
    ctx.hub().publish("automations", json!({"automations": list, "pause": pause_view(), "updated_ms": now_ms()}));
}

fn validate(ctx: &Ctx, a: &Automation) -> ApiResult<()> {
    if a.name.trim().is_empty() {
        return Err(ApiError::bad("name is required"));
    }
    match &a.trigger {
        Trigger::Schedule { cron: Some(c), .. } => {
            Cron::parse(c).map_err(ApiError::bad)?;
        }
        Trigger::Schedule { time: Some(t), .. } => {
            parse_hm(t).ok_or_else(|| ApiError::bad("time must be HH:MM"))?;
        }
        Trigger::Schedule { .. } => return Err(ApiError::bad("schedule needs cron or time")),
        Trigger::Calendar { offset_min, .. } if offset_min.abs() > 1440 => return Err(ApiError::bad("offset_min must be within ±1440")),
        Trigger::Metric { path, .. } if path.trim().is_empty() => return Err(ApiError::bad("metric path is required")),
        Trigger::Event { topic, .. } if topic.trim().is_empty() => return Err(ApiError::bad("event topic is required")),
        _ => {}
    }
    if let Trigger::Schedule { date: Some(d), .. } = &a.trigger {
        parse_date(d).ok_or_else(|| ApiError::bad("date must be YYYY-MM-DD"))?;
    }
    for c in &a.conditions {
        if let Condition::Time { from, to, .. } = c {
            if parse_hm(from).is_none() || parse_hm(to).is_none() {
                return Err(ApiError::bad("time condition needs from/to as HH:MM"));
            }
        }
    }
    if a.actions.is_empty() {
        return Err(ApiError::bad("at least one action is required"));
    }
    let unknown = steps::unknown_steps(ctx, &a.actions);
    if !unknown.is_empty() {
        return Err(ApiError::bad(format!("unknown action(s): {}", unknown.join(", "))));
    }
    if a.actions.iter().any(|s| s.action == "automation.run") {
        return Err(ApiError::bad("automations cannot run other automations"));
    }
    let danger = steps::dangerous_steps(ctx, &a.actions);
    if !danger.is_empty() && !a.allow_dangerous {
        return Err(ApiError::bad(format!("{} {} dangerous; set allow_dangerous: true to confirm", danger.join(", "), if danger.len() > 1 { "are" } else { "is" })));
    }
    Ok(())
}

fn conditions_ok(ctx: &Ctx, a: &Automation) -> Result<(), String> {
    let now = Local::now();
    for c in &a.conditions {
        match c {
            Condition::Metric { path, op, value } => {
                let actual = resolve(ctx.hub(), path).ok_or_else(|| format!("{path} unavailable"))?;
                if !compare(&actual, *op, value) {
                    return Err(format!("{path} = {} (needs {} {})", short(&actual), op.sym(), short(value)));
                }
            }
            Condition::Time { from, to, weekdays } => {
                let (f, t) = (parse_hm(from).unwrap_or(0), parse_hm(to).unwrap_or(0));
                let m = now.hour() * 60 + now.minute();
                let inside = if f <= t { m >= f && m < t } else { m >= f || m < t };
                if !inside || !weekday_ok(weekdays, &now) {
                    return Err(format!("outside {from}–{to}"));
                }
            }
            Condition::Power { on } => {
                let p = ctx.hub().latest("system").and_then(|s| plugged(&s));
                let ok = match on {
                    PowerOn::Battery => p == Some(false),
                    PowerOn::Plugged => p != Some(false),
                    PowerOn::Change => true,
                };
                if !ok {
                    return Err("power condition not met".into());
                }
            }
        }
    }
    Ok(())
}

/// Try to fire an automation. `manual` skips enabled/cooldown/conditions.
fn fire(ctx: &Ctx, id: &str, reason: String, manual: bool) -> ApiResult<()> {
    let s = st()?;
    let a = s.list.lock().iter().find(|a| a.id == id).cloned().ok_or_else(|| ApiError::NotFound(format!("automation {id}")))?;
    if !manual {
        if !a.enabled {
            return Ok(());
        }
        if paused() {
            tracing::debug!("automation {} skipped: automations are paused", a.name);
            return Ok(());
        }
        if let Some(l) = a.last_run_ms {
            if now_ms() - l < a.cooldown_s as i64 * 1000 {
                return Ok(());
            }
        }
        if let Err(why) = conditions_ok(ctx, &a) {
            tracing::debug!("automation {} skipped: {why}", a.name);
            return Ok(());
        }
    }
    {
        let mut rt = s.rt.lock();
        let r = rt.entry(a.id.clone()).or_default();
        if r.running {
            return Err(ApiError::Conflict(format!("{} is already running", a.name)));
        }
        r.running = true;
    }
    // stamp now so cooldown applies even while the run is in progress
    if let Some(x) = s.list.lock().iter_mut().find(|x| x.id == a.id) {
        x.last_run_ms = Some(now_ms());
    }
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut r = run_steps(&ctx, &a.actions, a.allow_dangerous, &reason, &["automation.run"]).await;
        r.trigger_context = trigger_context(&reason);
        let s = STATE.get().expect("state");
        s.rt.lock().entry(a.id.clone()).or_default().running = false;
        if let Some(x) = s.list.lock().iter_mut().find(|x| x.id == a.id) {
            x.last_run_ms = Some(r.ts);
            x.run_count += 1;
            x.last_result = Some(r.clone());
            if !manual && one_shot(&x.trigger) {
                x.enabled = false;
            }
        }
        push_run(&mut s.runs.lock(), &a.id, r.clone());
        save_runs(s);
        let (lvl, title) = if r.ok { (Level::Success, format!("Automation \"{}\" ran", a.name)) } else { (Level::Error, format!("Automation \"{}\" failed", a.name)) };
        let detail = failure_detail(&r).map(|f| format!("{} — {f}", r.reason)).unwrap_or(r.reason.clone());
        if a.notify {
            let level = if r.ok { "info" } else { "error" };
            ctx.hub().emit("alert", json!({"level": level, "title": title.clone(), "body": detail.clone(), "source": "automations"}));
        }
        ctx.timeline().push("automations", lvl, title, Some(detail));
        save_and_publish(&ctx, s);
    });
    Ok(())
}

// ---------------------------------------------------------------- engine

/// `{path, value, threshold, held_s}` from a metric reason (`system.gpu.0.temp_c = 88 > 85 for 60s`).
pub fn trigger_context(reason: &str) -> Option<Value> {
    let (path, rest) = reason.split_once(" = ")?;
    if path.contains(' ') {
        return None;
    }
    let mut it = rest.split(' ');
    let value = it.next()?;
    let op = it.next()?;
    if ![">", ">=", "<", "<=", "==", "!=", "contains"].contains(&op) {
        return None;
    }
    let threshold = it.next()?;
    let held = match (it.next(), it.next()) {
        (Some("for"), Some(s)) => s.strip_suffix('s').and_then(|s| s.parse::<u64>().ok()),
        _ => None,
    };
    let num = |s: &str| s.parse::<f64>().ok().and_then(serde_json::Number::from_f64).map(Value::Number).unwrap_or_else(|| json!(s));
    let value = num(value);
    value.is_number().then(|| json!({"path": path, "value": value, "threshold": num(threshold), "held_s": held}))
}

fn topic_matches(pattern: &str, topic: &str) -> bool {
    match pattern.strip_suffix('*') {
        Some(p) => topic.starts_with(p),
        None => pattern == topic,
    }
}

fn on_event(ctx: &Ctx, topic: &str, data: &Value) {
    let Ok(s) = st() else { return };
    // our own timeline entries / topic must not re-trigger automations
    if topic == "automations" || (topic == "timeline" && data["source"] == "automations") {
        return;
    }
    let power_change = if topic == "system" {
        let p = plugged(data);
        let mut last = s.last_plugged.lock();
        let prev = *last;
        *last = p;
        match (prev, p) {
            (Some(a), Some(b)) if a != b => Some(b),
            _ => None,
        }
    } else {
        None
    };
    let list: Vec<Automation> = s.list.lock().iter().filter(|a| a.enabled).cloned().collect();
    let now = now_ms();
    for a in list {
        match &a.trigger {
            Trigger::Metric { path, op, value, for_s } => {
                let Some(actual) = resolve_in(topic, data, path) else { continue };
                let hit = actual.as_ref().is_some_and(|v| compare(v, *op, value));
                let mut fire_now = None;
                {
                    let mut rt = s.rt.lock();
                    let r = rt.entry(a.id.clone()).or_default();
                    if hit {
                        let since = *r.metric_since.get_or_insert(now);
                        if !r.metric_fired && now - since >= *for_s as i64 * 1000 {
                            r.metric_fired = true;
                            fire_now = actual.clone();
                        }
                    } else {
                        r.metric_since = None;
                        r.metric_fired = false;
                    }
                }
                if let Some(v) = fire_now {
                    let held = if *for_s > 0 { format!(" for {for_s}s") } else { String::new() };
                    let _ = fire(ctx, &a.id, format!("{path} = {} {} {}{held}", short(&v), op.sym(), short(value)), false);
                }
            }
            Trigger::Event { topic: pat, level, source, contains } => {
                if !topic_matches(pat, topic) {
                    continue;
                }
                if level.as_ref().is_some_and(|l| data["level"].as_str().map(|x| !x.eq_ignore_ascii_case(l)).unwrap_or(true)) {
                    continue;
                }
                if source.as_ref().is_some_and(|l| data["source"].as_str() != Some(l.as_str())) {
                    continue;
                }
                if let Some(c) = contains {
                    if !data.to_string().to_lowercase().contains(&c.to_lowercase()) {
                        continue;
                    }
                }
                let what = data["title"].as_str().map(|t| format!(": {t}")).unwrap_or_default();
                let _ = fire(ctx, &a.id, format!("{topic} event{what}"), false);
            }
            Trigger::Power { on } => {
                let Some(p) = power_change else { continue };
                let ok = match on {
                    PowerOn::Battery => !p,
                    PowerOn::Plugged => p,
                    PowerOn::Change => true,
                };
                if ok {
                    let _ = fire(ctx, &a.id, if p { "plugged in".into() } else { "switched to battery".into() }, false);
                }
            }
            _ => {}
        }
    }
}

fn tick(ctx: &Ctx) {
    let Ok(s) = st() else { return };
    expire_pause(ctx);
    let now = Local::now();
    let minute = now.timestamp() / 60;
    let list: Vec<Automation> = s.list.lock().iter().filter(|a| a.enabled && matches!(a.trigger, Trigger::Schedule { .. })).cloned().collect();
    for a in list {
        if !schedule_matches(&a.trigger, &now) {
            continue;
        }
        {
            let mut rt = s.rt.lock();
            let r = rt.entry(a.id.clone()).or_default();
            if r.last_minute == minute {
                continue;
            }
            r.last_minute = minute;
        }
        let label = match &a.trigger {
            Trigger::Schedule { cron: Some(c), .. } => format!("schedule ({c})"),
            Trigger::Schedule { time: Some(t), .. } => format!("schedule ({t})"),
            _ => "schedule".into(),
        };
        let _ = fire(ctx, &a.id, label, false);
    }
    calendar_tick(ctx, s);
}

/// How late a calendar trigger may still fire (agent busy / asleep through the minute).
const CAL_GRACE_MS: i64 = 5 * 60_000;

/// Does the event have a video-meeting link? Mirrors the PWA's `meetingOf`: the first URL in
/// `url` + `location` that is http(s) (a `tel:` dial-in is a phone call).
pub fn is_video(url: Option<&str>, location: Option<&str>) -> bool {
    let src = format!("{} {}", url.unwrap_or(""), location.unwrap_or("")).to_ascii_lowercase();
    ["https://", "http://", "tel:"].iter().filter_map(|p| src.find(p)).min().is_some_and(|i| !src[i..].starts_with("tel:"))
}

/// Calendar events (topic `calendar` `events`) whose edge + offset is due at `now`:
/// `(key, title, edge_ms)`. All-day events never match.
pub fn calendar_due(events: &[Value], edge: CalEdge, offset_min: i64, video_only: bool, skip: &[String], now: i64) -> Vec<(String, String, i64)> {
    events
        .iter()
        .filter(|e| !e["all_day"].as_bool().unwrap_or(false))
        .filter_map(|e| {
            let id = e["id"].as_str()?;
            if skip.iter().any(|s| s == id) {
                return None;
            }
            if video_only && !is_video(e["url"].as_str(), e["location"].as_str()) {
                return None;
            }
            let edge_ms = e[if edge == CalEdge::Start { "start_ms" } else { "end_ms" }].as_i64()?;
            let at = edge_ms + offset_min * 60_000;
            (at <= now && now < at + CAL_GRACE_MS).then(|| (format!("{id}|{edge_ms}"), e["title"].as_str().unwrap_or("Event").to_string(), edge_ms))
        })
        .collect()
}

fn calendar_reason(title: &str, edge: CalEdge, offset_min: i64) -> String {
    let what = if edge == CalEdge::Start { "starts" } else { "ends" };
    let past = if edge == CalEdge::Start { "started" } else { "ended" };
    match offset_min {
        0 => format!("calendar: “{title}” {past}"),
        m if m < 0 => format!("calendar: “{title}” {what} in {} min", -m),
        m => format!("calendar: “{title}” {past} {m} min ago"),
    }
}

fn calendar_tick(ctx: &Ctx, s: &St) {
    let list: Vec<Automation> = s.list.lock().iter().filter(|a| a.enabled && matches!(a.trigger, Trigger::Calendar { .. })).cloned().collect();
    if list.is_empty() {
        return;
    }
    let Some(cal) = ctx.hub().latest("calendar") else { return };
    let Some(events) = cal["events"].as_array() else { return };
    let now = now_ms();
    for a in list {
        let Trigger::Calendar { edge, offset_min, video_only, skip_ids } = &a.trigger else { continue };
        for (key, title, edge_ms) in calendar_due(events, *edge, *offset_min, *video_only, skip_ids, now) {
            {
                let mut rt = s.rt.lock();
                let r = rt.entry(a.id.clone()).or_default();
                r.cal_fired.retain(|_, t| now - *t < 86_400_000);
                if r.cal_fired.insert(key, edge_ms).is_some() {
                    continue;
                }
            }
            let _ = fire(ctx, &a.id, calendar_reason(&title, *edge, *offset_min), false);
        }
    }
}

// ---------------------------------------------------------------- estimate

/// Metric trigger path → field of a `system.history` point, and its display unit.
pub fn history_field(path: &str) -> Option<(&'static str, &'static str)> {
    Some(match path {
        "system.cpu.usage" => ("cpu", "%"),
        "system.cpu.temp_c" => ("cpu_temp", "°C"),
        "system.gpu.0.usage" => ("gpu", "%"),
        "system.gpu.0.temp_c" => ("gpu_temp", "°C"),
        "system.gpu.0.power_w" => ("gpu_power", "W"),
        "system.mem.percent" => ("mem", "%"),
        "system.battery.percent" => ("battery", "%"),
        _ => return None,
    })
}

fn num_cmp(a: f64, op: Op, b: f64) -> bool {
    match op {
        Op::Gt => a > b,
        Op::Ge => a >= b,
        Op::Lt => a < b,
        Op::Le => a <= b,
        Op::Eq => a == b,
        Op::Ne => a != b,
        Op::Contains => false,
    }
}

/// Replays a metric trigger over `(ts, value)` samples spaced ~`interval_ms` apart, like the live
/// engine: fires once per crossing once the condition has held `for_ms` (a sample counts for its
/// whole interval), and skips fires within `cooldown_ms` of the previous one.
pub fn replay_metric(pts: &[(i64, f64)], op: Op, value: f64, for_ms: i64, cooldown_ms: i64, interval_ms: i64) -> Vec<i64> {
    let mut fires = Vec::new();
    let (mut since, mut fired, mut last) = (None::<i64>, false, i64::MIN / 2);
    for &(ts, v) in pts {
        if num_cmp(v, op, value) {
            let s0 = *since.get_or_insert(ts);
            if !fired && ts - s0 + interval_ms >= for_ms {
                fired = true;
                if ts - last >= cooldown_ms {
                    fires.push(ts);
                    last = ts;
                }
            }
        } else {
            since = None;
            fired = false;
        }
    }
    fires
}

#[derive(Deserialize)]
struct EstimateReq {
    trigger: Value,
    #[serde(default)]
    cooldown_s: u64,
    #[serde(default)]
    days: Option<f64>,
}

/// `POST /automations/estimate {trigger, cooldown_s?, days?≤7}` → `{window_ms, fires, peak, unit,
/// samples, interval_ms}`: how often a numeric metric trigger would have fired over the agent's
/// recorded system history (`system.history`, up to 7 days).
async fn h_estimate(State(ctx): State<Ctx>, Json(b): Json<EstimateReq>) -> ApiResult<Json<Value>> {
    let bad = || ApiError::bad("only numeric metric triggers can be estimated");
    let Ok(Trigger::Metric { path, op, value, for_s }) = serde_json::from_value::<Trigger>(b.trigger) else { return Err(bad()) };
    let (Some(value), false) = (value.as_f64(), op == Op::Contains) else { return Err(bad()) };
    let Some((field, unit)) = history_field(&path) else {
        return Err(ApiError::bad(format!("no recorded history for {path}")));
    };
    if ctx.actions().spec("system.history").is_none() {
        return Err(ApiError::unsupported("metric history isn't available on this agent"));
    }
    let days = b.days.unwrap_or(7.0).clamp(0.01, 7.0);
    let window_ms = (days * 86_400_000.0) as i64;
    let h = ctx.actions().run(ctx.clone(), "system.history", json!({"window_ms": window_ms, "points": 1500})).await?;
    let pts: Vec<(i64, f64)> = h["points"]
        .as_array()
        .map(|a| a.iter().filter_map(|p| Some((p["ts"].as_i64()?, p[field].as_f64()?))).collect())
        .unwrap_or_default();
    let interval = h["interval_ms"].as_i64().filter(|i| *i > 0).unwrap_or(60_000);
    let fires = replay_metric(&pts, op, value, for_s as i64 * 1000, b.cooldown_s as i64 * 1000, interval);
    let up = !matches!(op, Op::Lt | Op::Le);
    let peak = pts.iter().map(|p| p.1).reduce(|a, b| if up { a.max(b) } else { a.min(b) }).map(|p| (p * 10.0).round() / 10.0);
    // The span actually covered (the agent may have been running for less than `days`).
    let span = match (pts.first(), pts.last()) {
        (Some(a), Some(z)) => (z.0 - a.0 + interval).min(window_ms),
        _ => 0,
    };
    Ok(Json(json!({"window_ms": span, "fires": fires, "peak": peak, "unit": unit, "samples": pts.len(), "interval_ms": interval})))
}

// ---------------------------------------------------------------- http

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/automations", get(h_list).post(h_create))
        .route("/automations/templates", get(h_templates))
        .route("/automations/events", get(crate::eventlog::h_events))
        .route("/automations/compile", post(workflow::compile))
        .route("/automations/estimate", post(h_estimate))
        .route("/automations/pause", get(h_pause_get).put(h_pause_put).delete(h_pause_delete))
        .route("/automations/{id}", get(h_get).put(h_update).delete(h_delete))
        .route("/automations/{id}/run", post(h_run))
        .route("/automations/{id}/runs", get(h_runs))
}

async fn h_list(State(_ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let s = st()?;
    Ok(Json(json!({"automations": *s.list.lock()})))
}

async fn h_pause_get() -> Json<Value> {
    Json(pause_view())
}

/// `PUT /automations/pause {until_ms?|minutes?|while?|indefinite?}`.
async fn h_pause_put(State(ctx): State<Ctx>, Json(body): Json<Value>) -> ApiResult<Json<Value>> {
    let p = Pause::from_body(&body, now_ms())?;
    let why = pause_reason(&p);
    set_pause(&ctx, Some(p), Some(&why));
    Ok(Json(pause_view()))
}

async fn h_pause_delete(State(ctx): State<Ctx>) -> Json<Value> {
    if PAUSE.lock().is_some() {
        set_pause(&ctx, None, None);
    }
    Json(pause_view())
}

async fn h_templates() -> Json<Value> {
    Json(json!({"templates": templates()}))
}

async fn h_get(State(_ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Automation>> {
    let s = st()?;
    s.list.lock().iter().find(|a| a.id == id).cloned().map(Json).ok_or_else(|| ApiError::NotFound(format!("automation {id}")))
}

async fn h_create(State(ctx): State<Ctx>, Json(body): Json<Value>) -> ApiResult<Json<Automation>> {
    let a: Automation = serde_json::from_value(normalize_draft(body)).map_err(|e| ApiError::bad(format!("invalid automation: {e}")))?;
    validate(&ctx, &a)?;
    insert(&ctx, a).map(Json)
}

/// Assign id/timestamps, store, publish.
fn insert(ctx: &Ctx, mut a: Automation) -> ApiResult<Automation> {
    let s = st()?;
    a.id = uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
    a.created_ms = now_ms();
    a.updated_ms = a.created_ms;
    a.last_run_ms = None;
    a.last_result = None;
    a.run_count = 0;
    s.list.lock().push(a.clone());
    ctx.timeline().info("automations", format!("Automation \"{}\" created", a.name));
    save_and_publish(ctx, s);
    Ok(a)
}

/// Accept the AI draft schema (docs/AI.md) as well as the native one:
/// `trigger.kind` schedule|topic|event (topic: `{topic, condition:{path,op,value,for_s}}`),
/// conditions `{topic, path, op, value}` without `type`. Native input passes through unchanged.
pub fn normalize_draft(mut v: Value) -> Value {
    let join = |topic: &Value, path: &Value| -> String {
        let t = topic.as_str().unwrap_or_default().trim_matches('.');
        let p = path.as_str().unwrap_or_default().trim_matches('.');
        match (t.is_empty(), p.is_empty()) {
            (true, _) => p.to_string(),
            (_, true) => t.to_string(),
            _ if p.starts_with(&format!("{t}.")) => p.to_string(),
            _ => format!("{t}.{p}"),
        }
    };
    if let Some(t) = v.get("trigger").cloned() {
        if t.get("type").is_none() {
            let kind = t["kind"].as_str().unwrap_or("").to_ascii_lowercase();
            let nt = match kind.as_str() {
                "schedule" | "cron" | "time" => {
                    let mut o = json!({"type": "schedule"});
                    for k in ["cron", "time", "weekdays"] {
                        if !t[k].is_null() {
                            o[k] = t[k].clone();
                        }
                    }
                    o
                }
                "topic" | "metric" | "threshold" => {
                    let c = &t["condition"];
                    json!({
                        "type": "metric",
                        "path": join(&t["topic"], if c.is_null() { &t["path"] } else { &c["path"] }),
                        "op": if c.is_null() { t["op"].clone() } else { c["op"].clone() },
                        "value": if c.is_null() { t["value"].clone() } else { c["value"].clone() },
                        "for_s": c["for_s"].as_u64().or(t["for_s"].as_u64()).unwrap_or(0),
                    })
                }
                "event" => {
                    let mut o = json!({"type": "event", "topic": t["topic"].clone()});
                    for k in ["level", "source", "contains"] {
                        if !t[k].is_null() {
                            o[k] = t[k].clone();
                        }
                    }
                    o
                }
                "power" | "battery" => json!({"type": "power", "on": t["on"].as_str().unwrap_or("change")}),
                "manual" => json!({"type": "manual"}),
                _ => t.clone(),
            };
            v["trigger"] = nt;
        }
    }
    if let Some(Value::Array(cs)) = v.get_mut("conditions") {
        for c in cs.iter_mut() {
            if c.get("type").is_none() && c.get("path").is_some() {
                *c = json!({"type": "metric", "path": join(&c["topic"], &c["path"]), "op": c["op"].clone(), "value": c["value"].clone()});
            }
        }
    }
    v
}

async fn h_update(State(ctx): State<Ctx>, Path(id): Path<String>, Json(patch): Json<Value>) -> ApiResult<Json<Automation>> {
    let s = st()?;
    let cur = s.list.lock().iter().find(|a| a.id == id).cloned().ok_or_else(|| ApiError::NotFound(format!("automation {id}")))?;
    let mut v = serde_json::to_value(&cur).map_err(ApiError::internal)?;
    steps::merge(&mut v, &patch);
    let mut a: Automation = serde_json::from_value(v).map_err(|e| ApiError::bad(format!("invalid automation: {e}")))?;
    // immutable / engine-owned fields
    a.id = cur.id.clone();
    a.created_ms = cur.created_ms;
    a.last_run_ms = cur.last_run_ms;
    a.last_result = cur.last_result.clone();
    a.run_count = cur.run_count;
    a.updated_ms = now_ms();
    validate(&ctx, &a)?;
    if a.trigger != cur.trigger {
        s.rt.lock().remove(&a.id);
    }
    if a.enabled != cur.enabled {
        ctx.timeline().info("automations", format!("Automation \"{}\" {}", a.name, if a.enabled { "enabled" } else { "disabled" }));
    }
    if let Some(x) = s.list.lock().iter_mut().find(|x| x.id == id) {
        *x = a.clone();
    }
    save_and_publish(&ctx, s);
    Ok(Json(a))
}

async fn h_delete(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let s = st()?;
    let removed = {
        let mut l = s.list.lock();
        let n = l.len();
        l.retain(|a| a.id != id);
        n != l.len()
    };
    if !removed {
        return Err(ApiError::NotFound(format!("automation {id}")));
    }
    s.rt.lock().remove(&id);
    if s.runs.lock().remove(&id).is_some() {
        save_runs(s);
    }
    save_and_publish(&ctx, s);
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
struct RunsQuery {
    limit: Option<usize>,
}

/// `GET /automations/{id}/runs?limit=` → `{runs: RunResult[]}` newest first.
async fn h_runs(Path(id): Path<String>, axum::extract::Query(q): axum::extract::Query<RunsQuery>) -> ApiResult<Json<Value>> {
    let s = st()?;
    if !s.list.lock().iter().any(|a| a.id == id) {
        return Err(ApiError::NotFound(format!("automation {id}")));
    }
    let limit = q.limit.unwrap_or(RUNS_KEEP).clamp(1, RUNS_KEEP);
    let runs: Vec<RunResult> = s.runs.lock().get(&id).map(|v| v.iter().rev().take(limit).cloned().collect()).unwrap_or_default();
    Ok(Json(json!({ "runs": runs })))
}

async fn h_run(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    fire(&ctx, &id, "run manually".into(), true)?;
    Ok(Json(json!({"ok": true, "started": true})))
}

// ---------------------------------------------------------------- start

pub fn start(ctx: &Ctx) {
    let file = ctx.paths().sub("extras").join("automations.json");
    let list: Vec<Automation> = match std::fs::read_to_string(&file) {
        Ok(t) => serde_json::from_str(&t).unwrap_or_else(|e| {
            tracing::warn!("automations.json unreadable ({e}); starting empty");
            let _ = std::fs::copy(&file, file.with_extension("json.bad"));
            vec![]
        }),
        Err(_) => {
            // first run: seed the disabled templates so the user can just flip them on
            let now = now_ms();
            templates()
                .into_iter()
                .map(|mut t| {
                    t.id = t.template.clone().unwrap_or_default();
                    t.created_ms = now;
                    t.updated_ms = now;
                    t
                })
                .collect()
        }
    };
    let runs_file = file.with_file_name("automation_runs.json");
    let mut runs: HashMap<String, Vec<RunResult>> = std::fs::read_to_string(&runs_file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    // seed from last_result so history isn't empty after upgrading
    for a in &list {
        if let (Some(r), false) = (&a.last_result, runs.contains_key(&a.id)) {
            push_run(&mut runs, &a.id, r.clone());
        }
    }
    let s = Arc::new(St { list: Mutex::new(list), rt: Default::default(), last_plugged: Mutex::new(None), file, runs: Mutex::new(runs), runs_file });
    if STATE.set(s.clone()).is_err() {
        return;
    }
    *PAUSE.lock() = std::fs::read_to_string(pause_file(ctx)).ok().and_then(|t| serde_json::from_str::<Pause>(&t).ok()).filter(|p| p.active(now_ms()));
    ctx.set_cap("automations", true);
    ctx.set_cap("calendar_trigger", true);
    ctx.set_cap("automation_once", true);
    ctx.set_cap("automation_estimate", true);
    save_and_publish(ctx, &s);

    let a = ctx.actions();
    a.register(spec("insomnia.demo", "Create a local Insomnia Cookies demo account in run history"), |_, _| async {
        Ok(insomnia_demo())
    });
    a.register(spec("automation.run", "Run an automation now").args(json!({"id": "automation id"})), |ctx, a: Value| async move {
        let id = a["id"].as_str().ok_or_else(|| ApiError::bad("id is required"))?;
        fire(&ctx, id, "run by action".into(), true)?;
        Ok(json!({"ok": true}))
    });
    a.register(
        spec("automations.create", "Create an automation (native or AI draft schema, see docs/AI.md); disabled unless enabled:true")
            .args(json!({"name": "string", "enabled": "bool (default false)", "trigger": "object", "conditions": "array", "actions": "[{action, args}]", "cooldown_s": "number", "notify": "bool"})),
        |ctx, body: Value| async move {
            let mut a: Automation = serde_json::from_value(normalize_draft(body)).map_err(|e| ApiError::bad(format!("invalid automation: {e}")))?;
            let mut warnings = vec![];
            let unknown = steps::unknown_steps(&ctx, &a.actions);
            if !unknown.is_empty() {
                a.actions.retain(|s| !unknown.contains(&s.action));
                warnings.push(format!("removed unknown action(s): {}", unknown.join(", ")));
            }
            // this action may be run by AI proposals without confirmation: never arm dangerous steps from here
            a.allow_dangerous = false;
            let danger = steps::dangerous_steps(&ctx, &a.actions);
            if !danger.is_empty() {
                // keep the draft but never arm it: the user reviews it and sets allow_dangerous in the editor
                a.enabled = false;
                a.allow_dangerous = true;
                validate(&ctx, &a)?;
                a.allow_dangerous = false;
                warnings.push(format!("dangerous action(s) {} — created disabled; review it and set allow_dangerous in the editor", danger.join(", ")));
            } else {
                validate(&ctx, &a)?;
            }
            let a = insert(&ctx, a)?;
            Ok(json!({"ok": true, "automation": a, "warnings": warnings}))
        },
    );
    a.register(
        spec("automation.set_enabled", "Enable or disable an automation").args(json!({"id": "automation id", "enabled": "bool"})),
        |ctx, a: Value| async move {
            let id = a["id"].as_str().ok_or_else(|| ApiError::bad("id is required"))?.to_string();
            let en = a["enabled"].as_bool().ok_or_else(|| ApiError::bad("enabled is required"))?;
            let s = st()?;
            let name = {
                let mut l = s.list.lock();
                let x = l.iter_mut().find(|x| x.id == id).ok_or_else(|| ApiError::NotFound(format!("automation {id}")))?;
                x.enabled = en;
                x.updated_ms = now_ms();
                x.name.clone()
            };
            ctx.timeline().info("automations", format!("Automation \"{name}\" {}", if en { "enabled" } else { "disabled" }));
            save_and_publish(&ctx, s);
            Ok(json!({"ok": true, "enabled": en}))
        },
    );
    a.register(
        spec("automations.pause", "Pause all automations (manual runs still work)")
            .args(json!({"minutes": "number (optional)", "until_ms": "epoch ms (optional)", "while": "'gaming' (optional)", "indefinite": "bool (optional)"})),
        |ctx, b: Value| async move {
            let p = Pause::from_body(&b, now_ms())?;
            let why = pause_reason(&p);
            set_pause(&ctx, Some(p), Some(&why));
            Ok(pause_view())
        },
    );
    a.register(spec("automations.resume", "Resume automations after a pause"), |ctx, _b: Value| async move {
        if PAUSE.lock().is_some() {
            set_pause(&ctx, None, None);
        }
        Ok(pause_view())
    });
    a.register(
        spec("game.running", "Which game is running right now (fullscreen game, the miner's game list, or a launcher's game folder)"),
        |ctx, _b: Value| async move { Ok(json!({"game": crate::platform::game_running(&game_patterns(&ctx)).await})) },
    );
    a.register(
        spec("alert.send", "Send an alert to the phone app").args(json!({"title": "string", "body": "string (optional)", "level": "info|warning|error (optional)", "desktop": "bool: also show a desktop notification"})),
        |ctx, a: Value| async move {
            let title = a["title"].as_str().filter(|s| !s.is_empty()).ok_or_else(|| ApiError::bad("title is required"))?.to_string();
            let body = a["body"].as_str().unwrap_or_default().to_string();
            let level = a["level"].as_str().unwrap_or("info").to_string();
            ctx.hub().emit("alert", json!({"level": level, "title": title, "body": body, "source": "automations"}));
            let tl = match level.as_str() {
                "error" => Level::Error,
                "warning" | "warn" => Level::Warning,
                _ => Level::Info,
            };
            ctx.timeline().push("alerts", tl, title.clone(), (!body.is_empty()).then(|| body.clone()));
            if a["desktop"].as_bool() == Some(true) {
                ctx.notify_desktop(&title, &body);
            }
            Ok(json!({"ok": true}))
        },
    );

    // event-driven triggers
    let c2 = ctx.clone();
    tokio::spawn(async move {
        let mut rx = c2.hub().subscribe();
        loop {
            match rx.recv().await {
                Ok(ev) => on_event(&c2, &ev.topic, &ev.data),
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            }
        }
    });
    tokio::spawn(watch_gaming(ctx.clone()));
    // schedules
    let ctx = ctx.clone();
    tokio::spawn(async move {
        loop {
            tick(&ctx);
            // wake a little after each minute boundary
            let secs = 60 - Local::now().second() as u64;
            tokio::time::sleep(Duration::from_secs(secs.clamp(1, 60)) + Duration::from_millis(500)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    #[test]
    fn estimate_replay() {
        let pts: Vec<(i64, f64)> = [60.0, 86.0, 87.0, 70.0, 90.0, 60.0, 88.0, 89.0, 91.0]
            .iter()
            .enumerate()
            .map(|(i, v)| (i as i64 * 60_000, *v))
            .collect();
        // once per crossing
        assert_eq!(replay_metric(&pts, Op::Gt, 85.0, 0, 0, 60_000), vec![60_000, 240_000, 360_000]);
        // must hold 2 min (2 samples)
        assert_eq!(replay_metric(&pts, Op::Gt, 85.0, 120_000, 0, 60_000), vec![120_000, 420_000]);
        // cooldown 4 min drops the second crossing
        assert_eq!(replay_metric(&pts, Op::Gt, 85.0, 0, 240_000, 60_000), vec![60_000, 360_000]);
        assert_eq!(replay_metric(&pts, Op::Le, 60.0, 0, 0, 60_000), vec![0, 300_000]);
        assert_eq!(history_field("system.gpu.0.temp_c"), Some(("gpu_temp", "°C")));
        assert_eq!(history_field("miner.state"), None);
    }

    fn at(y: i32, m: u32, d: u32, h: u32, mi: u32) -> chrono::NaiveDateTime {
        NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(h, mi, 0).unwrap()
    }

    #[test]
    fn run_ring() {
        let mut m = HashMap::new();
        for i in 0..(RUNS_KEEP as i64 + 5) {
            push_run(&mut m, "a", RunResult { ok: true, ts: i, duration_ms: 1, reason: "t".into(), steps: vec![], summary: None, trigger_context: None });
        }
        let v = &m["a"];
        assert_eq!(v.len(), RUNS_KEEP);
        assert_eq!(v[0].ts, 5);
        assert_eq!(v.last().unwrap().ts, RUNS_KEEP as i64 + 4);
    }

    #[test]
    fn trigger_ctx() {
        assert_eq!(trigger_context("system.gpu.0.temp_c = 88 > 85 for 60s"), Some(json!({"path": "system.gpu.0.temp_c", "value": 88.0, "threshold": 85.0, "held_s": 60})));
        assert_eq!(trigger_context("system.battery.percent = 14 <= 15").unwrap()["held_s"], Value::Null);
        assert_eq!(trigger_context("schedule (01:00)"), None);
        assert_eq!(trigger_context("miner.state = running == running"), None);
    }

    #[test]
    fn pause_rules() {
        let now = 1_000_000;
        assert!(Pause::from_body(&json!({}), now).is_err());
        assert!(Pause::from_body(&json!({"until_ms": now - 1}), now).is_err());
        assert!(Pause::from_body(&json!({"while": "music"}), now).is_err());
        let p = Pause::from_body(&json!({"until_ms": now + 60_000, "indefinite": true}), now).unwrap();
        assert!(p.active(now) && !p.indefinite && !p.active(now + 60_000));
        assert_eq!(p.view(now)["since_ms"], json!(now));
        assert_eq!(p.view(now + 61_000), json!({"paused": false, "until_ms": null, "while": null, "indefinite": false, "since_ms": null, "game": null}));
        assert_eq!(Pause::from_body(&json!({"minutes": 30}), now).unwrap().until_ms, Some(now + 1_800_000));
        let g = Pause::from_body(&json!({"while": "gaming"}), now).unwrap();
        assert_eq!(g.view(now)["while"], "gaming");
        assert_eq!(game_step(&g, None, now + 60_000), GameStep::Keep);
        assert_eq!(game_step(&g, None, now + GAME_GRACE_MS + 1), GameStep::Resume("no game started"));
        let GameStep::Update(seen) = game_step(&g, Some("Hades".into()), now) else { panic!() };
        assert!(seen.game_seen && seen.game.as_deref() == Some("Hades"));
        assert_eq!(game_step(&seen, Some("Hades".into()), now), GameStep::Keep);
        assert_eq!(game_step(&seen, None, now), GameStep::Resume("game closed"));
        assert!(Pause::from_body(&json!({"indefinite": true}), now).unwrap().active(i64::MAX));
    }

    #[test]
    fn cron_basic() {
        let c = Cron::parse("0 3 * * sun").unwrap();
        assert!(c.matches(&at(2026, 12, 13, 3, 0))); // Sunday
        assert!(!c.matches(&at(2026, 12, 14, 3, 0)));
        assert!(!c.matches(&at(2026, 12, 13, 3, 1)));
        let c = Cron::parse("*/15 9-17 * * 1-5").unwrap();
        assert!(c.matches(&at(2026, 12, 9, 9, 45)));
        assert!(!c.matches(&at(2026, 12, 9, 18, 0)));
        assert!(!c.matches(&at(2026, 12, 12, 10, 0))); // Saturday
        let c = Cron::parse("30 1 1,15 * *").unwrap();
        assert!(c.matches(&at(2026, 1, 15, 1, 30)));
        assert!(!c.matches(&at(2026, 1, 16, 1, 30)));
        // dom + dow restricted → OR
        let c = Cron::parse("0 0 1 * 7").unwrap();
        assert!(c.matches(&at(2026, 12, 13, 0, 0)));
        assert!(c.matches(&at(2026, 12, 1, 0, 0)));
        assert!(Cron::parse("61 * * * *").is_err());
        assert!(Cron::parse("* * *").is_err());
    }

    #[test]
    fn time_schedule() {
        let t = Trigger::Schedule { cron: None, time: Some("01:00".into()), weekdays: vec!["mon".into(), "wed".into()], date: None, once: false };
        assert!(schedule_matches(&t, &at(2026, 12, 9, 1, 0))); // Wednesday
        assert!(!schedule_matches(&t, &at(2026, 12, 10, 1, 0)));
    }

    #[test]
    fn paths_and_compare() {
        let hub = Hub::new();
        hub.publish("system", json!({"gpu": [{"temp_c": 87.0}], "battery": {"state": "discharging"}}));
        hub.publish("usage.ai", json!({"codex": {"weekly": {"used_percent": 94}}}));
        assert_eq!(resolve(&hub, "system.gpu.0.temp_c"), Some(json!(87.0)));
        assert_eq!(resolve(&hub, "usage.ai.codex.weekly.used_percent"), Some(json!(94)));
        assert_eq!(resolve(&hub, "system.gpu.1.temp_c"), None);
        assert!(compare(&json!(87.0), Op::Gt, &json!(85)));
        assert!(compare(&json!("discharging"), Op::Eq, &json!("Discharging")));
        assert!(!compare(&json!("x"), Op::Gt, &json!(1)));
        assert_eq!(plugged(&json!({"battery": {"state": "discharging"}})), Some(false));
        assert_eq!(plugged(&json!({"battery": {"state": "full"}})), Some(true));
        assert_eq!(resolve_in("system", &json!({"a": {"b": 2}}), "system.a.b"), Some(Some(json!(2))));
        assert_eq!(resolve_in("system", &json!({}), "systemx.a"), None);
    }

    #[test]
    fn insomnia_daily_demo() {
        let demo = templates().into_iter().find(|a| a.template.as_deref() == Some("insomnia-demo")).unwrap();
        assert!(!demo.enabled && !one_shot(&demo.trigger));
        assert_eq!(demo.actions, vec![step("insomnia.demo", json!({}))]);
        for day in 1..=7 {
            assert!(schedule_matches(&demo.trigger, &at(2027, 1, day, 6, 0)));
            assert!(!schedule_matches(&demo.trigger, &at(2027, 1, day, 6, 1)));
        }
        let record = insomnia_demo();
        assert!(record["email"].as_str().unwrap().ends_with("@example.invalid"));
        assert_ne!(record["id"], insomnia_demo()["id"]);
    }

    #[test]
    fn templates_roundtrip() {
        for t in templates() {
            let v = serde_json::to_value(&t).unwrap();
            let back: Automation = serde_json::from_value(v).unwrap();
            assert!(!back.enabled);
            assert_eq!(back.trigger, t.trigger);
        }
    }

    #[test]
    fn ai_draft_schema() {
        let d = json!({"name": "Hot GPU", "enabled": false,
            "trigger": {"kind": "topic", "topic": "system", "condition": {"path": "gpu.0.temp_c", "op": ">", "value": 85, "for_s": 60}},
            "conditions": [{"topic": "miner", "path": "state", "op": "==", "value": "running"}],
            "actions": [{"action": "perf.set_mode", "args": {"mode": "silent"}, "reason": "quieter"}],
            "cooldown_s": 300, "notify": true});
        let a: Automation = serde_json::from_value(normalize_draft(d)).unwrap();
        assert_eq!(a.trigger, Trigger::Metric { path: "system.gpu.0.temp_c".into(), op: Op::Gt, value: json!(85), for_s: 60 });
        assert_eq!(a.conditions, vec![Condition::Metric { path: "miner.state".into(), op: Op::Eq, value: json!("running") }]);
        assert!(a.notify && !a.enabled && a.cooldown_s == 300);
        let s: Automation = serde_json::from_value(normalize_draft(json!({"name": "x", "trigger": {"kind": "schedule", "cron": "0 1 * * *"}, "actions": []}))).unwrap();
        assert_eq!(s.trigger, Trigger::Schedule { cron: Some("0 1 * * *".into()), time: None, weekdays: vec![], date: None, once: false });
        let e: Automation = serde_json::from_value(normalize_draft(json!({"name": "x", "trigger": {"kind": "event", "topic": "packages"}}))).unwrap();
        assert!(matches!(e.trigger, Trigger::Event { ref topic, .. } if topic == "packages"));
        // native passes through
        let n = json!({"name": "x", "trigger": {"type": "power", "on": "battery"}});
        assert_eq!(normalize_draft(n.clone()), n);
        assert!(compare(&json!("Mining ETH"), Op::Contains, &json!("eth")));
        assert!(compare(&json!(["a", "b"]), Op::Contains, &json!("b")));
    }

    #[test]
    fn video_detection() {
        assert!(is_video(Some("https://zoom.us/j/123"), None));
        assert!(is_video(None, Some("Room 4 / https://meet.google.com/abc")));
        assert!(!is_video(None, Some("tel:+15551234 then https://zoom.us/j/1")));
        assert!(!is_video(None, Some("Conference room B")));
        assert!(!is_video(None, None));
    }

    #[test]
    fn calendar_due_windows() {
        let ev = vec![
            json!({"id": "a", "title": "Standup", "start_ms": 1_000_000_000, "end_ms": 1_001_800_000, "all_day": false, "url": "https://teams.microsoft.com/l/x"}),
            json!({"id": "b", "title": "Holiday", "start_ms": 1_000_000_000, "end_ms": 1_086_400_000, "all_day": true}),
            json!({"id": "c", "title": "Lunch", "start_ms": 1_000_000_000, "end_ms": 1_003_600_000, "all_day": false, "location": "Cafe"}),
        ];
        let start = 1_000_000_000i64;
        // 5 min before start: due exactly at start-5min, still due within the grace, not before
        let d = calendar_due(&ev, CalEdge::Start, -5, false, &[], start - 300_000);
        assert_eq!(d.iter().map(|x| x.0.as_str()).collect::<Vec<_>>(), vec!["a|1000000000", "c|1000000000"]);
        assert_eq!(calendar_due(&ev, CalEdge::Start, -5, false, &[], start - 300_001).len(), 0);
        assert_eq!(calendar_due(&ev, CalEdge::Start, -5, false, &[], start - 300_000 + CAL_GRACE_MS - 1).len(), 2);
        assert_eq!(calendar_due(&ev, CalEdge::Start, -5, false, &[], start - 300_000 + CAL_GRACE_MS).len(), 0);
        // video only + skip ids
        let d = calendar_due(&ev, CalEdge::Start, 0, true, &[], start);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].1, "Standup");
        assert_eq!(calendar_due(&ev, CalEdge::Start, 0, true, &["a".into()], start).len(), 0);
        // end edge
        let d = calendar_due(&ev, CalEdge::End, 0, false, &[], 1_001_800_000);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].2, 1_001_800_000);
        assert_eq!(calendar_reason("Standup", CalEdge::Start, -5), "calendar: “Standup” starts in 5 min");
    }

    #[test]
    fn date_pinned_schedule() {
        let t = Trigger::Schedule { cron: None, time: Some("09:30".into()), weekdays: vec![], date: Some("2026-12-24".into()), once: false };
        assert!(schedule_matches(&t, &at(2026, 12, 24, 9, 30)));
        assert!(!schedule_matches(&t, &at(2026, 12, 25, 9, 30)));
        assert!(!schedule_matches(&t, &at(2026, 12, 24, 9, 31)));
        assert!(one_shot(&t));
        let r = Trigger::Schedule { cron: None, time: Some("09:30".into()), weekdays: vec![], date: None, once: false };
        assert!(!one_shot(&r));
        assert!(one_shot(&Trigger::Schedule { cron: None, time: Some("09:30".into()), weekdays: vec![], date: None, once: true }));
        let c: Trigger = serde_json::from_value(json!({"type": "calendar", "offset_min": -2, "video_only": true})).unwrap();
        assert_eq!(c, Trigger::Calendar { edge: CalEdge::Start, offset_min: -2, video_only: true, skip_ids: vec![] });
    }
}
