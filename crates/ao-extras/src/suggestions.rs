//! Automation suggestions mined from what the user actually does by hand.
//!
//! A recorder logs manual actions (shortcut runs, performance-mode changes, miner start/stop/pause,
//! VPN connects, all read from the timeline) and app starts (the `process` hub event) to
//! `extras/usage_log.jsonl` (28 days). Actions that happen inside an automation or shortcut run are
//! not manual and are dropped. `GET /automations/suggestions` mines that log for
//! * repeated actions at a similar time on the same weekdays → schedule trigger, and
//! * actions done within a few minutes after an app opens → `process` event trigger.
//!
//! Dismissals are persisted in `extras/suggestions_dismissed.json`.
use crate::automations::{self, Automation, Trigger};
use ao_core::timeline::TimelineEntry;
use ao_core::{now_ms, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::Json;
use chrono::{Datelike, Local, NaiveDate, NaiveDateTime, TimeZone, Timelike};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

const DAY_MS: i64 = 86_400_000;
/// Usage kept / mined.
const WINDOW_DAYS: i64 = 28;
/// Actions this close before an automation/shortcut "ran" entry were done by that run.
const RUN_WINDOW_MS: i64 = 120_000;
/// Pending entries wait this long for a run marker before they are logged as manual.
const SETTLE_MS: i64 = RUN_WINDOW_MS + 10_000;
/// The same app starting again within this window counts once.
const APP_DEDUPE_MS: i64 = 10 * 60_000;
/// App start → manual action correlation window (`[action − 3 min, action − 5 s]`).
const CORR_MAX_MS: i64 = 180_000;
const CORR_MIN_MS: i64 = 5_000;
/// Schedule cluster half-width (minutes).
const CLUSTER_MIN: i32 = 45;
const MAX_SUGGESTIONS: usize = 6;

/// One logged manual action or app start.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Usage {
    pub ts: i64,
    /// `action` | `app`.
    pub kind: String,
    /// Action id (`shortcut.run`, `perf.set_mode`, `miner.stop`, `vpn.connect`…); empty for apps.
    #[serde(default)]
    pub action: String,
    #[serde(default)]
    pub args: Value,
    /// Shortcut name / mode / VPN server / process name.
    #[serde(default)]
    pub label: String,
}

impl Usage {
    fn action(ts: i64, action: &str, args: Value, label: &str) -> Usage {
        Usage { ts, kind: "action".into(), action: action.into(), args, label: label.into() }
    }

    /// Identity of the action (action + args), e.g. `perf.set_mode {"mode":"turbo"}`.
    pub fn key(&self) -> String {
        if self.action == "shortcut.run" {
            return format!("shortcut.run {}", self.label);
        }
        format!("{} {}", self.action, self.args)
    }
}

// ---------------------------------------------------------------- classification

/// `Automation "X" ran|failed` or `Shortcut "X" ran|failed`: the end of a run. Returns `Some(true)`
/// for automations (everything just before was automatic) and `Some(false)` for shortcuts
/// (other actions just before were the shortcut's steps).
pub fn run_marker(source: &str, title: &str) -> Option<bool> {
    let ended = title.ends_with("\" ran") || title.ends_with("\" failed");
    match source {
        "automations" if ended && title.starts_with("Automation \"") => Some(true),
        "shortcuts" if ended && title.starts_with("Shortcut \"") => Some(false),
        _ => None,
    }
}

/// Manual action recorded in a timeline entry, if any.
pub fn classify(ts: i64, source: &str, title: &str) -> Option<Usage> {
    match source {
        "shortcuts" => {
            let name = title.strip_prefix("Shortcut \"")?.strip_suffix("\" ran")?;
            (!name.is_empty()).then(|| Usage::action(ts, "shortcut.run", json!({}), name))
        }
        "perf" => {
            let mode = title.strip_prefix("Performance mode: ")?.trim();
            (!mode.is_empty()).then(|| Usage::action(ts, "perf.set_mode", json!({ "mode": mode }), mode))
        }
        "miner" => {
            let a = if title.starts_with("Mining start requested") {
                "miner.start"
            } else if title.starts_with("Mining stop requested") {
                "miner.stop"
            } else if title == "Mining paused" {
                "miner.pause"
            } else if title == "Mining resumed" {
                "miner.resume"
            } else {
                return None;
            };
            Some(Usage::action(ts, a, json!({}), ""))
        }
        "vpn" => {
            let name = title.strip_prefix("VPN connect requested: ")?.trim();
            let args = if name.is_empty() || name == "IPVanish" { json!({}) } else { json!({ "name": name }) };
            Some(Usage::action(ts, "vpn.connect", args, name))
        }
        _ => None,
    }
}

/// Helpers, shells and system processes that start constantly or are spawned by the agent itself.
const NOISE_APPS: [&str; 44] = [
    "alwayson", "ao-agent", "powershell", "pwsh", "conhost", "openconsole", "cmd", "wmic", "reg", "sc", "schtasks", "taskkill", "tasklist", "netsh",
    "nvidia-smi", "rundll32", "svchost", "dllhost", "runtimebroker", "backgroundtaskhost", "searchprotocolhost", "searchfilterhost", "searchindexer",
    "wmiprvse", "smartscreen", "audiodg", "werfault", "wermgr", "consent", "sihost", "taskhostw", "ctfmon", "msedgewebview2", "git", "cargo", "rustc",
    "node", "python", "python3", "sh", "bash", "agy", "tailscale", "ipvanish",
];

pub fn noise_app(name: &str) -> bool {
    let l = name.trim().to_ascii_lowercase();
    let base = l.strip_suffix(".exe").unwrap_or(&l);
    base.is_empty() || NOISE_APPS.contains(&base) || base.ends_with("helper") || base.ends_with("updater") || base.contains("crashpad") || base.starts_with("kworker")
}

/// Filters run markers and settles entries before they are logged. Pure (driven by timestamps) so
/// the live recorder and the timeline backfill share it.
#[derive(Default)]
pub struct Recorder {
    pending: VecDeque<Usage>,
    last_app: HashMap<String, i64>,
}

impl Recorder {
    pub fn timeline(&mut self, ts: i64, source: &str, title: &str) {
        if let Some(auto) = run_marker(source, title) {
            // the run's own steps (and, for automations, the shortcuts they ran) weren't manual
            self.pending.retain(|u| u.kind != "action" || u.ts < ts - RUN_WINDOW_MS || (!auto && u.action == "shortcut.run"));
        }
        if let Some(u) = classify(ts, source, title) {
            self.pending.push_back(u);
        }
    }

    pub fn app_start(&mut self, ts: i64, name: &str) {
        if noise_app(name) {
            return;
        }
        let key = name.to_ascii_lowercase();
        if self.last_app.get(&key).is_some_and(|t| ts - t < APP_DEDUPE_MS) {
            return;
        }
        self.last_app.insert(key, ts);
        self.pending.push_back(Usage { ts, kind: "app".into(), action: String::new(), args: Value::Null, label: name.to_string() });
    }

    /// Entries old enough that no run marker can still claim them (all of them with `force`).
    pub fn settle(&mut self, now: i64, force: bool) -> Vec<Usage> {
        let mut out = vec![];
        while self.pending.front().is_some_and(|u| force || now - u.ts >= SETTLE_MS) {
            out.extend(self.pending.pop_front());
        }
        self.last_app.retain(|_, t| now - *t < APP_DEDUPE_MS);
        out
    }
}

// ---------------------------------------------------------------- mining

/// A detected habit, before it is turned into an automation suggestion.
#[derive(Debug, Clone, PartialEq)]
pub enum Pattern {
    Schedule {
        key: String,
        sample: Usage,
        /// Minutes after midnight, rounded to 5.
        minute: u32,
        /// Sunday = 0.
        weekdays: Vec<u32>,
        count: usize,
        first_ts: i64,
    },
    AfterApp {
        key: String,
        sample: Usage,
        app: String,
        count: usize,
        first_ts: i64,
    },
}

fn circ(a: i32, b: i32) -> i32 {
    let d = (a - b).rem_euclid(1440);
    if d > 720 {
        d - 1440
    } else {
        d
    }
}

/// How many times each weekday occurs between `from` and `to` (inclusive).
fn weekday_occurrences(from: NaiveDate, to: NaiveDate) -> [usize; 7] {
    let mut occ = [0usize; 7];
    let mut d = from;
    while d <= to {
        occ[d.weekday().num_days_from_sunday() as usize] += 1;
        d = d.succ_opt().unwrap_or(to + chrono::Days::new(1));
    }
    occ
}

/// Repeated manual actions at a similar local time on the same weekdays.
/// `events` are (local time, usage) of manual actions; `observed_from` is when logging began.
pub fn mine_schedules(events: &[(NaiveDateTime, Usage)], observed_from: NaiveDateTime, now: NaiveDateTime) -> Vec<Pattern> {
    let start = observed_from.max(now - chrono::Duration::days(WINDOW_DAYS));
    let occ = weekday_occurrences(start.date(), now.date());
    let mut by_key: BTreeMap<String, Vec<&(NaiveDateTime, Usage)>> = BTreeMap::new();
    for e in events.iter().filter(|(t, u)| *t >= start && *t <= now && u.kind == "action") {
        by_key.entry(e.1.key()).or_default().push(e);
    }
    let mut out = vec![];
    for (key, hits) in by_key {
        let mins: Vec<i32> = hits.iter().map(|(t, _)| (t.hour() * 60 + t.minute()) as i32).collect();
        // the anchor whose ±45 min cluster covers the most distinct days
        let mut best: Option<(usize, i32)> = None;
        for &a in &mins {
            let days: HashSet<NaiveDate> = hits.iter().zip(&mins).filter(|(_, m)| circ(**m, a).abs() <= CLUSTER_MIN).map(|((t, _), _)| t.date()).collect();
            if best.is_none_or(|(n, _)| days.len() > n) {
                best = Some((days.len(), a));
            }
        }
        let Some((ndays, anchor)) = best else { continue };
        if ndays < 4 {
            continue;
        }
        // one hit per day (the first) inside the cluster
        let mut per_day: BTreeMap<NaiveDate, (i32, &(NaiveDateTime, Usage))> = BTreeMap::new();
        for (e, m) in hits.iter().zip(&mins) {
            let off = circ(*m, anchor);
            if off.abs() <= CLUSTER_MIN {
                per_day.entry(e.0.date()).or_insert((off, e));
            }
        }
        let mut wd = [0usize; 7];
        for d in per_day.keys() {
            wd[d.weekday().num_days_from_sunday() as usize] += 1;
        }
        let mut days: Vec<u32> = (0..7u32).filter(|&d| wd[d as usize] >= 2 && wd[d as usize] * 5 >= occ[d as usize] * 2).collect();
        if days.len() >= 6 {
            days = (0..7).collect();
        }
        if days.is_empty() {
            continue;
        }
        let hit: usize = days.iter().map(|d| wd[*d as usize]).sum();
        let possible: usize = days.iter().map(|d| occ[*d as usize]).sum();
        if hit < 4 || hit * 2 < possible {
            continue;
        }
        let in_days: Vec<&(i32, &(NaiveDateTime, Usage))> = per_day.values().filter(|(_, e)| days.contains(&e.0.weekday().num_days_from_sunday())).collect();
        let last = in_days.iter().map(|(_, e)| e.0).max();
        if last.is_none_or(|l| now - l > chrono::Duration::days(10)) {
            continue;
        }
        let mut offs: Vec<i32> = in_days.iter().map(|(o, _)| *o).collect();
        offs.sort_unstable();
        let median = offs[offs.len() / 2];
        let minute = (((anchor + median).rem_euclid(1440) + 2) / 5 * 5) as u32 % 1440;
        let first = in_days.iter().map(|(_, e)| e).min_by_key(|e| e.0).expect("non-empty");
        out.push(Pattern::Schedule { key, sample: first.1.clone(), minute, weekdays: days, count: hit, first_ts: first.1.ts });
    }
    out
}

/// Manual actions that regularly follow an app start by a few minutes.
type PairStats = (usize, BTreeSet<NaiveDate>, Usage, String);

pub fn mine_after_app(log: &[Usage], since: i64, ts_to_date: &dyn Fn(i64) -> NaiveDate, ignore_for_miner: &[String]) -> Vec<Pattern> {
    let apps: Vec<&Usage> = log.iter().filter(|u| u.kind == "app" && u.ts >= since).collect();
    let mut starts: HashMap<String, usize> = HashMap::new();
    for a in &apps {
        *starts.entry(a.label.to_ascii_lowercase()).or_default() += 1;
    }
    // (app, action key) → (count, days, first sample)
    let mut pairs: BTreeMap<(String, String), PairStats> = BTreeMap::new();
    for m in log.iter().filter(|u| u.kind == "action" && u.ts >= since) {
        let mut seen = HashSet::new();
        for a in apps.iter().filter(|a| a.ts <= m.ts - CORR_MIN_MS && a.ts >= m.ts - CORR_MAX_MS) {
            let app = a.label.to_ascii_lowercase();
            if !seen.insert(app.clone()) {
                continue;
            }
            let e = pairs.entry((app, m.key())).or_insert_with(|| (0, BTreeSet::new(), m.clone(), a.label.clone()));
            e.0 += 1;
            e.1.insert(ts_to_date(m.ts));
        }
    }
    let mut out = vec![];
    for ((app, key), (count, days, sample, label)) in pairs {
        let total = starts.get(&app).copied().unwrap_or(0);
        if days.len() < 3 || count * 2 < total {
            continue;
        }
        let base = app.strip_suffix(".exe").unwrap_or(&app);
        // the miner already pauses for its own game list
        if sample.action.starts_with("miner.") && ignore_for_miner.iter().any(|p| p.trim().to_ascii_lowercase().trim_end_matches(".exe") == base) {
            continue;
        }
        out.push(Pattern::AfterApp { key, first_ts: sample.ts, sample, app: label, count });
    }
    // one app per action (the strongest)
    out.sort_by_key(|p| match p {
        Pattern::AfterApp { count, .. } => std::cmp::Reverse(*count),
        _ => std::cmp::Reverse(0),
    });
    let mut keys = HashSet::new();
    out.retain(|p| match p {
        Pattern::AfterApp { key, .. } => keys.insert(key.clone()),
        _ => true,
    });
    out
}

// ---------------------------------------------------------------- wording

const DAY_NAMES: [&str; 7] = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const DAY_IDS: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/// (title suffix, sentence phrase): `("on weekdays", "on weekdays")`, `("Fridays & Saturdays", "on Fridays and Saturdays")`.
pub fn days_phrase(days: &[u32]) -> (String, String) {
    let set: BTreeSet<u32> = days.iter().copied().collect();
    let group = |s: &str| (s.to_string(), s.to_string());
    if set.len() == 7 {
        return group("every day");
    }
    if set == [1, 2, 3, 4, 5].into() {
        return group("on weekdays");
    }
    if set == [0, 6].into() {
        return group("on weekends");
    }
    // Monday-first order
    let mut v: Vec<u32> = set.into_iter().collect();
    v.sort_by_key(|d| (d + 6) % 7);
    let names: Vec<&str> = v.iter().map(|d| DAY_NAMES[*d as usize]).collect();
    let join = |sep: &str| match names.len() {
        1 => names[0].to_string(),
        n => format!("{} {sep} {}", names[..n - 1].join(", "), names[n - 1]),
    };
    (join("&"), format!("on {}", join("and")))
}

pub fn time_phrase(minute: u32) -> String {
    let (h, m) = (minute / 60, minute % 60);
    let (h12, ap) = (if h % 12 == 0 { 12 } else { h % 12 }, if h < 12 { "AM" } else { "PM" });
    if m == 0 {
        format!("around {h12} {ap}")
    } else {
        format!("at about {h12}:{m:02} {ap}")
    }
}

fn cap(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

/// (title, verb phrase, icon, colour) for an action.
pub fn describe(u: &Usage) -> (String, String, &'static str, &'static str) {
    match u.action.as_str() {
        "shortcut.run" => (u.label.clone(), format!("run “{}”", u.label), "sparkle", "blue"),
        "perf.set_mode" => {
            let mode = cap(u.args["mode"].as_str().unwrap_or(&u.label));
            let (icon, color) = match mode.to_ascii_lowercase().as_str() {
                "turbo" | "performance" | "manual" => ("bolt", "red"),
                "silent" | "quiet" | "eco" => ("leaf", "green"),
                _ => ("gauge", "blue"),
            };
            (format!("{mode} mode"), format!("switch to {mode} mode"), icon, color)
        }
        "miner.stop" => ("Stop mining".into(), "stop the miner".into(), "stop", "graphite"),
        "miner.pause" => ("Pause mining".into(), "pause mining".into(), "pause", "amber"),
        "miner.start" => ("Start mining".into(), "start mining".into(), "pickaxe", "amber"),
        "miner.resume" => ("Resume mining".into(), "resume mining".into(), "pickaxe", "amber"),
        "vpn.connect" => {
            let to = if u.label.is_empty() || u.label == "IPVanish" { String::new() } else { format!(" ({})", u.label) };
            (format!("Connect the VPN{to}"), format!("connect the VPN{to}"), "shield", "teal")
        }
        a => (a.to_string(), format!("run {a}"), "sparkle", "blue"),
    }
}

fn evidence(count: usize, first_ts: i64, now: i64) -> Value {
    let days = (((now - first_ts) as f64 / DAY_MS as f64).ceil() as i64).clamp(1, WINDOW_DAYS);
    let span = if days >= 13 {
        let w = (days as f64 / 7.0).round() as i64;
        format!("{w} weeks")
    } else if days == 7 {
        "a week".into()
    } else if days == 1 {
        "a day".into()
    } else {
        format!("{days} days")
    };
    json!({"count": count, "days": days, "label": format!("seen {count}× in {span}")})
}

/// FNV-1a, for stable suggestion ids.
fn fnv(s: &str) -> u64 {
    s.bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3))
}

/// What the mined pattern needs from the live agent.
pub struct Env<'a> {
    pub now: i64,
    /// Shortcut name → (id, icon, colour, dangerous).
    pub shortcuts: &'a HashMap<String, (String, String, String, bool)>,
    pub dangerous: &'a dyn Fn(&str) -> bool,
    pub automations: &'a [Automation],
    pub dismissed: &'a HashSet<String>,
}

/// Does an existing automation already do `action+args` from this kind of trigger (or have this name)?
fn covered(autos: &[Automation], title: &str, action: &str, args: &Value, schedule: bool) -> bool {
    autos.iter().any(|a| {
        a.name.eq_ignore_ascii_case(title)
            || (matches!(a.trigger, Trigger::Schedule { .. }) == schedule
                && matches!(a.trigger, Trigger::Schedule { .. } | Trigger::Event { .. })
                && a.actions.iter().any(|s| s.action == action && (s.args == *args || (args.as_object().is_some_and(|o| o.is_empty()) && s.args.is_null()))))
    })
}

pub fn to_suggestion(p: &Pattern, env: &Env) -> Option<Value> {
    let (sample, count, first_ts) = match p {
        Pattern::Schedule { sample, count, first_ts, .. } | Pattern::AfterApp { sample, count, first_ts, .. } => (sample, *count, *first_ts),
    };
    let (what, verb, icon, color) = describe(sample);
    let mut icon_s = icon.to_string();
    let mut color_s = color.to_string();
    let mut args = sample.args.clone();
    if sample.action == "shortcut.run" {
        let (id, ic, co, danger) = env.shortcuts.get(&sample.label)?;
        if *danger {
            // shortcuts with dangerous steps need an explicit confirm; don't propose arming them
            return None;
        }
        args = json!({ "id": id });
        if !ic.is_empty() {
            icon_s = ic.clone();
        }
        if !co.is_empty() {
            color_s = co.clone();
        }
    }
    let (id_sig, title, why, trigger, schedule) = match p {
        Pattern::Schedule { key, minute, weekdays, .. } => {
            let (suffix, phrase) = days_phrase(weekdays);
            let title = format!("{what} {suffix}");
            let why = format!("You {verb} {} {phrase}.", time_phrase(*minute));
            let days: Vec<&str> = if weekdays.len() == 7 { vec![] } else { weekdays.iter().map(|d| DAY_IDS[*d as usize]).collect() };
            let mut trig = json!({"type": "schedule", "time": format!("{:02}:{:02}", minute / 60, minute % 60)});
            if !days.is_empty() {
                trig["weekdays"] = json!(days);
            }
            (format!("s|{key}|{suffix}|{}", minute / 60), title, why, trig, true)
        }
        Pattern::AfterApp { key, app, .. } => {
            let label = crate::platform::game_label(app);
            let title = format!("{what} when {label} opens");
            let why = format!("You {verb} by hand within a few minutes of opening {label}.");
            let trig = json!({"type": "event", "topic": "process", "contains": format!("{} started", app.to_ascii_lowercase())});
            (format!("a|{key}|{}", app.to_ascii_lowercase()), title, why, trig, false)
        }
    };
    let id = format!("sg-{:012x}", fnv(&id_sig) & 0xffff_ffff_ffff);
    if env.dismissed.contains(&id) || covered(env.automations, &title, &sample.action, &args, schedule) {
        return None;
    }
    let mut input = json!({
        "name": title,
        "description": why,
        "trigger": trigger,
        "conditions": [],
        "actions": [{"action": sample.action, "args": args}],
        "cooldown_s": if schedule { 60 } else { 300 },
    });
    if (env.dangerous)(&sample.action) {
        input["allow_dangerous"] = json!(true);
    }
    Some(json!({
        "id": id,
        "title": title,
        "why": why,
        "evidence": evidence(count, first_ts, env.now),
        "icon": icon_s,
        "color": color_s,
        "input": input,
    }))
}

// ---------------------------------------------------------------- live state

struct St {
    log: Mutex<Vec<Usage>>,
    rec: Mutex<Recorder>,
    file: PathBuf,
    dismissed: Mutex<HashSet<String>>,
    dismissed_file: PathBuf,
    /// When usage logging began (bounds the weekday occurrence counts).
    since_file: PathBuf,
    since_ms: Mutex<i64>,
}

static STATE: OnceLock<St> = OnceLock::new();

fn local(ts: i64) -> NaiveDateTime {
    Local.timestamp_millis_opt(ts).single().map(|d| d.naive_local()).unwrap_or_default()
}

fn append(s: &St, items: &[Usage]) {
    if items.is_empty() {
        return;
    }
    s.log.lock().extend(items.iter().cloned());
    let r = std::fs::OpenOptions::new().create(true).append(true).open(&s.file).and_then(|mut f| {
        let mut buf = String::new();
        for u in items {
            buf.push_str(&serde_json::to_string(u).unwrap_or_default());
            buf.push('\n');
        }
        f.write_all(buf.as_bytes())
    });
    if let Err(e) = r {
        tracing::warn!("suggestions: writing usage log failed: {e}");
    }
}

/// Drop entries older than the window (memory + file).
fn compact(s: &St) {
    let cutoff = now_ms() - WINDOW_DAYS * DAY_MS;
    let mut log = s.log.lock();
    let n = log.len();
    log.retain(|u| u.ts >= cutoff);
    if log.len() != n {
        let text: String = log.iter().map(|u| serde_json::to_string(u).unwrap_or_default() + "\n").collect();
        let tmp = s.file.with_extension("jsonl.tmp");
        if std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, &s.file)).is_err() {
            tracing::warn!("suggestions: compacting usage log failed");
        }
    }
}

/// Seed the log from the persisted timeline (manual actions only; no app starts there).
fn backfill(timeline: &std::path::Path, cutoff: i64) -> (Vec<Usage>, Option<i64>) {
    let Ok(text) = std::fs::read_to_string(timeline) else { return (vec![], None) };
    let mut entries: Vec<TimelineEntry> = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    entries.sort_by_key(|e| e.ts);
    let first = entries.first().map(|e| e.ts);
    let mut rec = Recorder::default();
    for e in entries.iter().filter(|e| e.ts >= cutoff) {
        rec.timeline(e.ts, &e.source, &e.title);
    }
    (rec.settle(i64::MAX, true), first)
}

fn shortcut_map(ctx: &Ctx) -> HashMap<String, (String, String, String, bool)> {
    let mut m = HashMap::new();
    if let Some(v) = ctx.hub().latest("shortcuts") {
        for s in v["shortcuts"].as_array().into_iter().flatten() {
            let (Some(name), Some(id)) = (s["name"].as_str(), s["id"].as_str()) else { continue };
            let st = |k: &str| s[k].as_str().unwrap_or_default().to_string();
            m.insert(name.to_string(), (id.to_string(), st("icon"), st("color"), s["dangerous"].as_bool().unwrap_or(false)));
        }
    }
    m
}

fn game_list(ctx: &Ctx) -> Vec<String> {
    let v = ctx.module_config::<Value>("miner");
    v["rules"]["pause_processes"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}

pub fn suggestions(ctx: &Ctx) -> Vec<Value> {
    let Some(s) = STATE.get() else { return vec![] };
    let now = now_ms();
    let since = now - WINDOW_DAYS * DAY_MS;
    let log = s.log.lock().clone();
    let events: Vec<(NaiveDateTime, Usage)> = log.iter().filter(|u| u.kind == "action").map(|u| (local(u.ts), u.clone())).collect();
    let mut patterns = mine_schedules(&events, local(*s.since_ms.lock()), local(now));
    patterns.extend(mine_after_app(&log, since, &|ts| local(ts).date(), &game_list(ctx)));
    patterns.sort_by_key(|p| match p {
        Pattern::Schedule { count, .. } | Pattern::AfterApp { count, .. } => std::cmp::Reverse(*count),
    });
    let shortcuts = shortcut_map(ctx);
    let autos = automations::list();
    let dismissed = s.dismissed.lock().clone();
    let actions = ctx.actions();
    let dangerous = |a: &str| actions.spec(a).is_some_and(|sp| sp.dangerous);
    let env = Env { now, shortcuts: &shortcuts, dangerous: &dangerous, automations: &autos, dismissed: &dismissed };
    let mut seen = HashSet::new();
    patterns.iter().filter_map(|p| to_suggestion(p, &env)).filter(|v| seen.insert(v["id"].as_str().unwrap_or_default().to_string())).take(MAX_SUGGESTIONS).collect()
}

// ---------------------------------------------------------------- http

pub fn router() -> ModRouter {
    axum::Router::new().route("/automations/suggestions", get(h_list)).route("/automations/suggestions/{id}/dismiss", post(h_dismiss))
}

async fn h_list(State(ctx): State<Ctx>) -> Json<Value> {
    Json(json!({ "suggestions": suggestions(&ctx) }))
}

async fn h_dismiss(Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let s = STATE.get().ok_or_else(|| ao_core::ApiError::unsupported("suggestions not started"))?;
    let set = {
        let mut d = s.dismissed.lock();
        d.insert(id);
        d.clone()
    };
    crate::steps::save_json(&s.dismissed_file, &set).map_err(ao_core::ApiError::internal)?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- start

pub fn start(ctx: &Ctx) {
    let dir = ctx.paths().sub("extras");
    let file = dir.join("usage_log.jsonl");
    let since_file = dir.join("usage_log_since.json");
    let fresh = !file.exists();
    let cutoff = now_ms() - WINDOW_DAYS * DAY_MS;
    let log: Vec<Usage> = std::fs::read_to_string(&file).map(|t| t.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()).unwrap_or_default();
    let dismissed_file = dir.join("suggestions_dismissed.json");
    let dismissed: HashSet<String> = std::fs::read_to_string(&dismissed_file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let since_ms: i64 = std::fs::read_to_string(&since_file).ok().and_then(|t| t.trim().parse().ok()).unwrap_or_else(now_ms);
    let st = St { log: Mutex::new(log), rec: Default::default(), file, dismissed: Mutex::new(dismissed), dismissed_file, since_file, since_ms: Mutex::new(since_ms) };
    if STATE.set(st).is_err() {
        return;
    }
    let s = STATE.get().expect("state");
    if fresh {
        let (seed, first) = backfill(&ctx.paths().data.join("timeline.jsonl"), cutoff);
        let since = first.unwrap_or_else(now_ms).max(cutoff);
        *s.since_ms.lock() = since;
        append(s, &seed);
        if seed.is_empty() {
            // make sure the file exists so we don't backfill again
            let _ = std::fs::OpenOptions::new().create(true).append(true).open(&s.file);
        }
    }
    let _ = std::fs::write(&s.since_file, s.since_ms.lock().to_string());
    compact(s);
    ctx.set_cap("automation_suggestions", true);

    let c = ctx.clone();
    tokio::spawn(async move {
        let mut rx = c.hub().subscribe();
        let mut tick = tokio::time::interval(Duration::from_secs(30));
        let mut last_compact = now_ms();
        loop {
            tokio::select! {
                ev = rx.recv() => match ev {
                    Ok(ev) => match ev.topic.as_str() {
                        "timeline" => {
                            let d = &ev.data;
                            let ts = d["ts"].as_i64().unwrap_or(ev.ts);
                            s.rec.lock().timeline(ts, d["source"].as_str().unwrap_or_default(), d["title"].as_str().unwrap_or_default());
                        }
                        "process" if ev.data["event"] == "start" => {
                            if let Some(n) = ev.data["name"].as_str() {
                                s.rec.lock().app_start(ev.ts, n);
                            }
                        }
                        _ => {}
                    },
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                },
                _ = tick.tick() => {
                    let now = now_ms();
                    let done = s.rec.lock().settle(now, false);
                    append(s, &done);
                    if now - last_compact > DAY_MS / 4 {
                        last_compact = now;
                        compact(s);
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn at(y: i32, m: u32, d: u32, h: u32, mi: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(h, mi, 0).unwrap()
    }

    fn sc(name: &str) -> Usage {
        Usage::action(0, "shortcut.run", json!({}), name)
    }

    #[test]
    fn classifies_timeline() {
        assert_eq!(classify(1, "shortcuts", "Shortcut \"Movie night\" ran").unwrap().label, "Movie night");
        assert!(classify(1, "shortcuts", "Shortcut \"Movie night\" failed").is_none());
        let p = classify(1, "perf", "Performance mode: turbo").unwrap();
        assert_eq!(p.key(), "perf.set_mode {\"mode\":\"turbo\"}");
        assert_eq!(classify(1, "miner", "Mining stop requested (ETC, RVN)").unwrap().action, "miner.stop");
        assert!(classify(1, "miner", "Auto-starting mining (ETC)").is_none());
        assert_eq!(classify(1, "vpn", "VPN connect requested: Amsterdam").unwrap().args, json!({"name": "Amsterdam"}));
        assert_eq!(run_marker("automations", "Automation \"x\" ran"), Some(true));
        assert_eq!(run_marker("shortcuts", "Shortcut \"x\" failed"), Some(false));
        assert_eq!(run_marker("automations", "Automation \"x\" created"), None);
    }

    #[test]
    fn recorder_drops_automatic_actions() {
        let mut r = Recorder::default();
        r.timeline(1_000, "perf", "Performance mode: silent"); // manual
        r.timeline(500_000, "perf", "Performance mode: turbo"); // part of the shortcut below
        r.timeline(505_000, "shortcuts", "Shortcut \"Game\" ran");
        r.timeline(900_000, "shortcuts", "Shortcut \"Movie\" ran"); // run by the automation below
        r.timeline(901_000, "automations", "Automation \"Fri\" ran");
        r.app_start(902_000, "steam.exe");
        r.app_start(903_000, "Steam.exe"); // dedupe
        r.app_start(903_000, "powershell.exe"); // noise
        assert_eq!(r.settle(600_000, false).iter().map(|u| u.ts).collect::<Vec<_>>(), vec![1_000]);
        let rest = r.settle(2_000_000, false);
        let labels: Vec<&str> = rest.iter().map(|u| u.label.as_str()).collect();
        assert_eq!(labels, vec!["Game", "steam.exe"]);
    }

    /// Movie night on Fridays and Saturdays around 8 PM for three weeks, plus noise.
    fn movie_log() -> Vec<(NaiveDateTime, Usage)> {
        let mut v = vec![];
        for (d, h, m) in [(4, 20, 5), (5, 19, 50), (11, 20, 0), (12, 20, 10), (18, 19, 55), (19, 20, 2)] {
            v.push((at(2026, 12, d, h, m), sc("Movie night")));
        }
        v.push((at(2026, 12, 9, 13, 0), sc("Movie night"))); // a Wednesday lunch, outside the cluster
        v.push((at(2026, 12, 7, 9, 0), sc("Random")));
        v.push((at(2026, 12, 14, 18, 0), sc("Random")));
        v
    }

    #[test]
    fn mines_weekend_schedule() {
        let pats = mine_schedules(&movie_log(), at(2026, 12, 1, 0, 0), at(2026, 12, 20, 12, 0));
        assert_eq!(pats.len(), 1);
        let Pattern::Schedule { minute, weekdays, count, sample, .. } = &pats[0] else { panic!() };
        assert_eq!((*minute, weekdays.clone(), *count), (20 * 60, vec![5, 6], 6));
        assert_eq!(sample.label, "Movie night");
        assert_eq!(days_phrase(weekdays), ("Fridays & Saturdays".into(), "on Fridays and Saturdays".into()));
        assert_eq!(time_phrase(*minute), "around 8 PM");
        // stale habits are ignored
        assert!(mine_schedules(&movie_log(), at(2026, 12, 1, 0, 0), at(2027, 1, 5, 12, 0)).is_empty());
    }

    #[test]
    fn mines_weekdays_and_daily() {
        let mut v = vec![];
        for d in 1..=19 {
            let t = at(2026, 1, d, 8, 10 + (d % 3) * 5);
            if (1..=5).contains(&t.weekday().num_days_from_sunday()) {
                v.push((t, Usage::action(0, "perf.set_mode", json!({"mode": "balanced"}), "balanced")));
            }
            v.push((at(2026, 1, d, 23, 30), Usage::action(0, "miner.stop", json!({}), "")));
        }
        let pats = mine_schedules(&v, at(2026, 1, 1, 0, 0), at(2026, 1, 19, 23, 59));
        assert_eq!(pats.len(), 2);
        let days: Vec<(Vec<u32>, u32)> = pats
            .iter()
            .map(|p| match p {
                Pattern::Schedule { weekdays, minute, .. } => (weekdays.clone(), *minute),
                _ => panic!(),
            })
            .collect();
        assert!(days.contains(&(vec![1, 2, 3, 4, 5], 8 * 60 + 15)));
        assert!(days.contains(&((0..7).collect(), 23 * 60 + 30)));
        assert_eq!(days_phrase(&[1, 2, 3, 4, 5]).0, "on weekdays");
        assert_eq!(days_phrase(&[1, 3, 5]).1, "on Mondays, Wednesdays and Fridays");
        assert_eq!(time_phrase(8 * 60 + 15), "at about 8:15 AM");
    }

    #[test]
    fn mines_after_app() {
        let day = |d: i64| d * DAY_MS;
        let mut log = vec![];
        for d in 0..4 {
            log.push(Usage { ts: day(d) + 1_000_000, kind: "app".into(), action: String::new(), args: Value::Null, label: "Cyberpunk2077.exe".into() });
            log.push(Usage::action(day(d) + 1_060_000, "perf.set_mode", json!({"mode": "turbo"}), "turbo"));
            // spotify starts every day too but the action isn't tied to it on most days
            log.push(Usage { ts: day(d) + 5_000_000, kind: "app".into(), action: String::new(), args: Value::Null, label: "Spotify.exe".into() });
        }
        log.push(Usage { ts: day(5), kind: "app".into(), action: String::new(), args: Value::Null, label: "Cyberpunk2077.exe".into() });
        let date = |ts: i64| NaiveDate::from_ymd_opt(2026, 1, 1).unwrap() + chrono::Days::new((ts / DAY_MS) as u64);
        let pats = mine_after_app(&log, 0, &date, &[]);
        assert_eq!(pats.len(), 1);
        let Pattern::AfterApp { app, count, .. } = &pats[0] else { panic!() };
        assert_eq!((app.as_str(), *count), ("Cyberpunk2077.exe", 4));
        // miner actions for games the miner already pauses for are skipped
        let mlog: Vec<Usage> = log.iter().map(|u| if u.kind == "action" { Usage::action(u.ts, "miner.pause", json!({}), "") } else { u.clone() }).collect();
        assert!(mine_after_app(&mlog, 0, &date, &["cyberpunk2077".into()]).is_empty());
    }

    #[test]
    fn builds_suggestions() {
        let pats = mine_schedules(&movie_log(), at(2026, 12, 1, 0, 0), at(2026, 12, 20, 12, 0));
        let mut shortcuts = HashMap::new();
        shortcuts.insert("Movie night".to_string(), ("movie".to_string(), "film".to_string(), "orange".to_string(), false));
        let no = |_: &str| false;
        let dismissed = HashSet::new();
        let now = Local.from_local_datetime(&at(2026, 12, 20, 12, 0)).unwrap().timestamp_millis();
        let mut p = pats[0].clone();
        if let Pattern::Schedule { first_ts, .. } = &mut p {
            *first_ts = now - 14 * DAY_MS;
        }
        let env = Env { now, shortcuts: &shortcuts, dangerous: &no, automations: &[], dismissed: &dismissed };
        let s = to_suggestion(&p, &env).unwrap();
        assert_eq!(s["title"], "Movie night Fridays & Saturdays");
        assert_eq!(s["why"], "You run “Movie night” around 8 PM on Fridays and Saturdays.");
        assert_eq!(s["evidence"], json!({"count": 6, "days": 14, "label": "seen 6× in 2 weeks"}));
        assert_eq!((s["icon"].as_str(), s["color"].as_str()), (Some("film"), Some("orange")));
        assert_eq!(s["input"]["trigger"], json!({"type": "schedule", "time": "20:00", "weekdays": ["fri", "sat"]}));
        assert_eq!(s["input"]["actions"], json!([{"action": "shortcut.run", "args": {"id": "movie"}}]));
        assert!(s["input"].get("allow_dangerous").is_none());
        // the native automation parser accepts the input
        let a: Automation = serde_json::from_value(s["input"].clone()).unwrap();
        assert!(matches!(a.trigger, Trigger::Schedule { .. }));
        // dismissed / already automated → hidden
        let dismissed: HashSet<String> = [s["id"].as_str().unwrap().to_string()].into();
        assert!(to_suggestion(&p, &Env { dismissed: &dismissed, ..env }).is_none());
        let env = Env { now, shortcuts: &shortcuts, dangerous: &no, automations: std::slice::from_ref(&a), dismissed: &HashSet::new() };
        assert!(to_suggestion(&p, &env).is_none());
        // deleted shortcut → nothing to suggest
        let env = Env { now, shortcuts: &HashMap::new(), dangerous: &no, automations: &[], dismissed: &HashSet::new() };
        assert!(to_suggestion(&p, &env).is_none());
        // after-app wording + dangerous flag
        let app = Pattern::AfterApp { key: "miner.resume {}".into(), sample: Usage::action(now, "miner.resume", json!({}), ""), app: "Zoom.exe".into(), count: 5, first_ts: now - 3 * DAY_MS };
        let yes = |_: &str| true;
        let s = to_suggestion(&app, &Env { now, shortcuts: &shortcuts, dangerous: &yes, automations: &[], dismissed: &HashSet::new() }).unwrap();
        assert_eq!(s["title"], "Resume mining when Zoom opens");
        assert_eq!(s["input"]["trigger"], json!({"type": "event", "topic": "process", "contains": "zoom.exe started"}));
        assert_eq!(s["input"]["allow_dangerous"], true);
        assert_eq!(s["evidence"]["label"], "seen 5× in 3 days");
    }
}
