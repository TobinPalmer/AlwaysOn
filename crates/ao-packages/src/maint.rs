//! Overnight maintenance window: at `at` (local), once the PC is idle (and no game / miner, if
//! asked), pause mining, install the updates the scope + policy allow, restart if one needs it,
//! resume mining and leave a summary. Persisted in `packages/maintenance.json`.
use super::{alert, cfg, publish, st, upgrade, MgrStatus};
use crate::parse::Update;
use ao_core::timeline::Level;
use ao_core::{now_ms, ApiError, ApiResult, Ctx};
use chrono::{Local, NaiveDateTime, NaiveTime, TimeZone};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

/// How long after `at` the window keeps waiting for its conditions before giving up for the night.
const WINDOW_H: i64 = 4;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LastRun {
    pub ts: i64,
    pub ok: bool,
    pub summary: String,
    #[serde(default)]
    pub job: Option<String>,
    #[serde(default)]
    pub count: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Maint {
    pub enabled: bool,
    /// Local `HH:MM`.
    pub at: String,
    pub idle_min: u32,
    /// `safe | all | drivers`
    pub scope: String,
    pub pause_miner: bool,
    /// `if_needed | never`
    pub restart: String,
    /// `security | no_major | off`
    pub policy: String,
    pub skip_gaming: bool,
    pub skip_mining: bool,
    pub notify_done: bool,
    pub last_run: Option<LastRun>,
}

impl Default for Maint {
    fn default() -> Self {
        Self {
            enabled: false,
            at: "03:00".into(),
            idle_min: 15,
            scope: "safe".into(),
            pause_miner: true,
            restart: "if_needed".into(),
            policy: "no_major".into(),
            skip_gaming: true,
            skip_mining: false,
            notify_done: true,
            last_run: None,
        }
    }
}

static M: Mutex<Option<Maint>> = Mutex::new(None);
static RUNNING: Mutex<bool> = Mutex::new(false);

fn file(ctx: &Ctx) -> std::path::PathBuf {
    ctx.paths().sub("packages").join("maintenance.json")
}

pub fn get(ctx: &Ctx) -> Maint {
    let mut g = M.lock();
    if g.is_none() {
        *g = Some(std::fs::read_to_string(file(ctx)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default());
    }
    g.clone().unwrap_or_default()
}

fn save(ctx: &Ctx, m: Maint) {
    if let Ok(s) = serde_json::to_string_pretty(&m) {
        let _ = std::fs::write(file(ctx), s);
    }
    *M.lock() = Some(m);
}

pub fn parse_at(at: &str) -> Option<NaiveTime> {
    let (h, m) = at.split_once(':')?;
    if h.is_empty() || h.len() > 2 || m.len() != 2 {
        return None;
    }
    NaiveTime::from_hms_opt(h.parse().ok()?, m.parse().ok()?, 0)
}

/// Apply a partial PUT body (same fields as the GET shape; unknown fields ignored).
pub fn apply(m: &mut Maint, b: &Value) -> ApiResult<()> {
    if let Some(at) = b.get("at").filter(|v| !v.is_null()) {
        let s = at.as_str().ok_or_else(|| ApiError::bad("at must be HH:MM"))?;
        parse_at(s).ok_or_else(|| ApiError::bad("at must be HH:MM"))?;
        m.at = s.to_string();
    }
    let pick = |k: &str, allowed: &[&str]| -> ApiResult<Option<String>> {
        match b.get(k).and_then(|v| v.as_str()) {
            None => Ok(None),
            Some(s) if allowed.contains(&s) => Ok(Some(s.to_string())),
            Some(_) => Err(ApiError::bad(format!("{k} must be one of {}", allowed.join("|")))),
        }
    };
    if let Some(s) = pick("scope", &["safe", "all", "drivers"])? {
        m.scope = s;
    }
    if let Some(s) = pick("restart", &["if_needed", "never"])? {
        m.restart = s;
    }
    if let Some(s) = pick("policy", &["security", "no_major", "off"])? {
        m.policy = s;
    }
    if let Some(n) = b.get("idle_min").and_then(|v| v.as_u64()) {
        if n > 240 {
            return Err(ApiError::bad("idle_min must be 0–240"));
        }
        m.idle_min = n as u32;
    }
    let flag = |k: &str| b.get(k).and_then(|v| v.as_bool());
    if let Some(v) = flag("enabled") {
        m.enabled = v;
    }
    if let Some(v) = flag("pause_miner") {
        m.pause_miner = v;
    }
    if let Some(v) = flag("skip_gaming") {
        m.skip_gaming = v;
    }
    if let Some(v) = flag("skip_mining") {
        m.skip_mining = v;
    }
    if let Some(v) = flag("notify_done") {
        m.notify_done = v;
    }
    Ok(())
}

/// Windows Update driver package or a display driver.
fn is_driver(mgr: &str, u: &Update) -> bool {
    u.stops_miner || (mgr == "winupdate" && u.source.as_deref().is_some_and(|s| s.eq_ignore_ascii_case("Drivers")))
}

fn is_security(u: &Update) -> bool {
    let n = u.name.to_lowercase();
    u.security || u.source.as_deref().is_some_and(|s| s.to_lowercase().contains("security")) || n.contains("security") || n.contains("defender")
}

fn is_major(u: &Update) -> bool {
    u.risk.as_deref().is_some_and(|r| r.starts_with("Major version"))
}

/// Which updates tonight's window installs, per manager: `(manager, ids or None = all of them, updates)`.
/// Never firmware, pinned or truncated ids. A manager that can't target single packages only runs
/// when every one of its updates qualifies.
/// `(manager, package ids or None = everything, updates)` chosen for a maintenance run.
pub type Selection = (String, Option<Vec<String>>, Vec<Update>);

pub fn select(m: &Maint, managers: &[MgrStatus], disabled: &[String]) -> Vec<Selection> {
    let mut out = Vec::new();
    for s in managers.iter().filter(|s| s.available && !s.updates.is_empty() && !disabled.contains(&s.id)) {
        let ok = |u: &Update| {
            if u.firmware || u.explicit || u.truncated {
                return false;
            }
            let drv = is_driver(&s.id, u);
            let scope_ok = match m.scope.as_str() {
                "drivers" => true,
                "all" => !drv,
                _ => !drv && u.risk.is_none(),
            };
            let policy_ok = match m.policy.as_str() {
                "security" => is_security(u),
                "no_major" => !is_major(u),
                _ => true,
            };
            scope_ok && policy_ok
        };
        let pick: Vec<Update> = s.updates.iter().filter(|u| ok(u)).cloned().collect();
        if pick.is_empty() {
            continue;
        }
        if pick.len() == s.updates.len() {
            out.push((s.id.clone(), None, pick));
        } else if s.features.upgrade_selected {
            let ids = pick.iter().map(|u| u.id.clone()).collect();
            out.push((s.id.clone(), Some(ids), pick));
        }
    }
    out
}

fn needs_restart(mgr: &str, u: &Update) -> bool {
    u.reboot || (mgr == "winupdate" && u.name.to_lowercase().contains("cumulative"))
}

/// (count, restarts, pause minutes) for a selection.
pub fn estimate(m: &Maint, sel: &[Selection]) -> (usize, usize, u64) {
    let count: usize = sel.iter().map(|s| s.2.len()).sum();
    let restarts = sel.iter().flat_map(|s| s.2.iter().map(move |u| (s.0.as_str(), u))).filter(|(mg, u)| needs_restart(mg, u)).count();
    let drivers = sel.iter().flat_map(|s| s.2.iter().map(move |u| (s.0.as_str(), u))).filter(|(mg, u)| is_driver(mg, u)).count() as u64;
    let secs = count as u64 * 25 + drivers * 240 + if restarts > 0 && m.restart == "if_needed" { 150 } else { 0 };
    let pause = if m.pause_miner && count > 0 { ((secs as f64 / 60.0).round() as u64).max(1) } else { 0 };
    (count, restarts, pause)
}

/// `03:00` → `3 AM`, `21:30` → `9:30 PM`.
pub fn hour_label(at: &str) -> String {
    let Some(t) = parse_at(at) else { return at.to_string() };
    let (h, mi) = (chrono::Timelike::hour(&t), chrono::Timelike::minute(&t));
    let h12 = if h % 12 == 0 { 12 } else { h % 12 };
    let ap = if h < 12 { "AM" } else { "PM" };
    if mi == 0 {
        format!("{h12} {ap}")
    } else {
        format!("{h12}:{mi:02} {ap}")
    }
}

/// The plan steps the phone shows.
pub fn steps(m: &Maint, count: usize, restarts: usize, pause_min: u64) -> Vec<Value> {
    let mut v = vec![json!({"id": "wait", "label": format!("After {}, once the PC is idle", hour_label(&m.at)),
        "detail": format!("No keyboard or mouse for {} min{}{}", m.idle_min, if m.skip_gaming { ", no game running" } else { "" }, if m.skip_mining { ", miner stopped" } else { "" })})];
    if m.pause_miner {
        v.push(json!({"id": "pause", "label": "Pause mining", "detail": format!("The miner stops cleanly for about {} min", pause_min.max(1))}));
    }
    let detail = if m.policy == "security" {
        "Security fixes only. Everything else waits for you"
    } else {
        match m.scope.as_str() {
            "all" => "Every app update, majors included. Drivers, pinned apps and BIOS stay put",
            "drivers" => "Every app update plus drivers. Pinned apps and BIOS stay put",
            _ => "Low-risk only. Major versions, drivers, pinned apps and BIOS stay put",
        }
    };
    v.push(json!({"id": "install", "label": format!("Install {count} {}", if count == 1 { "update" } else { "updates" }), "detail": detail}));
    if m.restart == "if_needed" {
        let d = if restarts > 0 { format!("{restarts} update{} will need it", if restarts == 1 { "" } else { "s" }) } else { "Only when an update asks for it".into() };
        v.push(json!({"id": "restart", "label": "Restart if needed", "detail": d}));
    }
    if m.pause_miner {
        v.push(json!({"id": "resume", "label": "Resume mining", "detail": if m.notify_done { "Then a summary notification is waiting in the morning" } else { "Then the summary is in Recent activity" }}));
    }
    v
}

/// Local time of today's window start.
fn start_on(day: chrono::NaiveDate, t: NaiveTime) -> Option<i64> {
    Local.from_local_datetime(&NaiveDateTime::new(day, t)).earliest().map(|d| d.timestamp_millis())
}

/// Next window start after `now` (epoch ms).
pub fn next_ms(m: &Maint, now: i64) -> Option<i64> {
    if !m.enabled {
        return None;
    }
    let t = parse_at(&m.at)?;
    let today = Local.timestamp_millis_opt(now).single()?.date_naive();
    let s = start_on(today, t)?;
    if s > now {
        Some(s)
    } else {
        start_on(today.succ_opt()?, t)
    }
}

/// The full GET shape.
pub fn view(ctx: &Ctx) -> Value {
    let m = get(ctx);
    let managers: Vec<MgrStatus> = super::visible_managers();
    let sel = select(&m, &managers, &cfg(ctx).disabled);
    let (count, restarts, pause_min) = estimate(&m, &sel);
    let mut v = serde_json::to_value(&m).unwrap_or_default();
    v["next_ms"] = json!(next_ms(&m, now_ms()));
    v["steps"] = json!(steps(&m, count, restarts, pause_min));
    v["count"] = json!(count);
    v["pause_min"] = json!(pause_min);
    v["running"] = json!(*RUNNING.lock());
    v
}

pub fn put(ctx: &Ctx, b: &Value) -> ApiResult<Value> {
    let mut m = get(ctx);
    apply(&mut m, b)?;
    save(ctx, m);
    publish(ctx);
    Ok(view(ctx))
}

pub fn disable(ctx: &Ctx) -> Value {
    let mut m = get(ctx);
    m.enabled = false;
    save(ctx, m);
    publish(ctx);
    view(ctx)
}

// ---------------------------------------------------------------------------------------------
// scheduler

/// Why the window can't start right now (`None` = go).
async fn blocker(ctx: &Ctx, m: &Maint) -> Option<String> {
    let sys = ctx.hub().latest("system");
    if let Some(idle) = sys.as_ref().and_then(|s| s["idle_s"].as_u64()) {
        if idle < m.idle_min as u64 * 60 {
            return Some(format!("the PC wasn't idle for {} min", m.idle_min));
        }
    }
    if sys.as_ref().and_then(|s| s["battery"]["state"].as_str()).is_some_and(|s| s == "discharging" || s == "empty") {
        return Some("the PC was on battery".into());
    }
    if m.skip_mining && ctx.hub().latest("miner").is_some_and(|v| v["state"] == "mining") {
        return Some("the miner was running".into());
    }
    if m.skip_gaming {
        if let Ok(v) = ctx.actions().run(ctx.clone(), "game.running", json!({})).await {
            if let Some(g) = v["game"].as_str() {
                return Some(format!("{g} was running"));
            }
        }
    }
    None
}

async fn wait_job(mut rx: tokio::sync::watch::Receiver<bool>) {
    while !*rx.borrow() {
        if rx.changed().await.is_err() {
            break;
        }
    }
}

fn finish(ctx: &Ctx, ok: bool, summary: String, job: Option<String>, count: Option<usize>) {
    let mut m = get(ctx);
    m.last_run = Some(LastRun { ts: now_ms(), ok, summary: summary.clone(), job, count });
    let notify = m.notify_done;
    save(ctx, m);
    let title = if ok { "Overnight updates finished" } else { "Overnight updates didn't run" };
    ctx.timeline().push("packages", if ok { Level::Success } else { Level::Warning }, title, Some(summary.clone()));
    if notify {
        alert(ctx, if ok { "success" } else { "warning" }, title, &summary);
    }
    publish(ctx);
}

/// Run tonight's window now (conditions already checked).
async fn run(ctx: &Ctx) {
    let m = get(ctx);
    let managers: Vec<MgrStatus> = super::visible_managers();
    let sel = select(&m, &managers, &cfg(ctx).disabled);
    let (count, restarts, _) = estimate(&m, &sel);
    if count == 0 {
        finish(ctx, true, "Nothing to install tonight".into(), None, Some(0));
        return;
    }
    *RUNNING.lock() = true;
    publish(ctx);
    let started = now_ms();
    let mining = ctx.hub().latest("miner").is_some_and(|v| v["state"] == "mining");
    let paused = m.pause_miner && mining && ctx.actions().run(ctx.clone(), "miner.pause", json!({})).await.is_ok();
    let (mut ok_n, mut last_job, mut failed) = (0usize, None, Vec::new());
    for (mid, ids, ups) in &sel {
        match upgrade(ctx, mid, ids.clone()) {
            Ok((id, rx)) => {
                wait_job(rx).await;
                let info = st().history.lock().iter().rev().find(|j| j.id == id).cloned();
                let good = info.as_ref().is_some_and(|i| i.status == super::JobStatus::Success);
                if good {
                    ok_n += ups.len();
                } else {
                    failed.push(mid.clone());
                }
                last_job = Some(id);
            }
            Err(e) => {
                tracing::warn!("maintenance: {mid}: {e}");
                failed.push(mid.clone());
            }
        }
    }
    let mut parts = vec![format!("{ok_n} updated")];
    if !failed.is_empty() {
        parts.push(format!("failed: {}", failed.join(", ")));
    }
    let restart = m.restart == "if_needed" && restarts > 0 && ok_n > 0;
    if paused {
        parts.push(format!("mining paused {} min", ((now_ms() - started) as f64 / 60_000.0).round().max(1.0)));
    }
    if restart {
        parts.push("restarting".into());
    }
    *RUNNING.lock() = false;
    finish(ctx, failed.is_empty(), parts.join(" · "), last_job, Some(count));
    if restart {
        // the miner starts with the agent after the reboot
        if let Err(e) = ctx.actions().run(ctx.clone(), "power.restart", json!({"delay_s": 120})).await {
            tracing::warn!("maintenance: restart failed: {e}");
        }
    } else if paused {
        let _ = ctx.actions().run(ctx.clone(), "miner.resume", json!({})).await;
    }
}

/// One scheduler tick (every minute).
async fn tick(ctx: &Ctx, last_block: &mut Option<String>) {
    let m = get(ctx);
    if !m.enabled || *RUNNING.lock() {
        return;
    }
    let Some(t) = parse_at(&m.at) else { return };
    let now = now_ms();
    let Some(today) = Local.timestamp_millis_opt(now).single().map(|d| d.date_naive()) else { return };
    // the window that is open now: today's, or yesterday's when `at` is late and the window crosses midnight
    let start = [Some(today), today.pred_opt()].into_iter().flatten().filter_map(|d| start_on(d, t)).find(|s| *s <= now && now < s + WINDOW_H * 3_600_000);
    let Some(start) = start else { return };
    if m.last_run.as_ref().is_some_and(|r| r.ts >= start) {
        return;
    }
    match blocker(ctx, &m).await {
        None => {
            *last_block = None;
            run(ctx).await;
        }
        Some(why) => {
            if now + 60_000 >= start + WINDOW_H * 3_600_000 {
                finish(ctx, false, format!("Skipped tonight: {why}"), None, Some(0));
            }
            *last_block = Some(why);
        }
    }
}

pub fn spawn(ctx: &Ctx) {
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut last_block = None;
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            tick(&ctx, &mut last_block).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::managers::MgrFeatures;

    fn mgr(id: &str, selected: bool, ups: Vec<Update>) -> MgrStatus {
        MgrStatus { id: id.into(), name: id.into(), available: true, updates: ups, features: MgrFeatures { upgrade_selected: selected, ..Default::default() }, ..Default::default() }
    }
    fn up(id: &str) -> Update {
        Update { id: id.into(), name: id.into(), current: "1.0".into(), latest: "1.1".into(), ..Default::default() }
    }

    #[test]
    fn put_validation() {
        let mut m = Maint::default();
        assert!(apply(&mut m, &json!({"at": "3am"})).is_err());
        assert!(apply(&mut m, &json!({"scope": "everything"})).is_err());
        apply(&mut m, &json!({"at": "02:30", "enabled": true, "scope": "drivers", "policy": "security", "skip_mining": true})).unwrap();
        assert_eq!((m.at.as_str(), m.enabled, m.scope.as_str(), m.policy.as_str(), m.skip_mining), ("02:30", true, "drivers", "security", true));
        assert_eq!(hour_label("03:00"), "3 AM");
        assert_eq!(hour_label("21:30"), "9:30 PM");
        assert_eq!(hour_label("00:00"), "12 AM");
    }

    #[test]
    fn selection() {
        let mut major = up("node");
        major.current = "20.0".into();
        major.latest = "22.0".into();
        crate::parse::annotate("npm", &mut major);
        let mut pinned = up("slack");
        pinned.explicit = true;
        let mut fw = up("bios");
        fw.firmware = true;
        let mut drv = up("nv");
        drv.source = Some("Drivers".into());
        let mut sec = up("kb1");
        sec.security = true;
        sec.reboot = true;
        let managers = vec![
            mgr("winget", true, vec![up("a"), pinned.clone(), up("b")]),
            mgr("npm", true, vec![major.clone()]),
            mgr("winupdate", false, vec![sec.clone(), drv.clone(), fw.clone()]),
            mgr("apt", false, vec![up("x")]),
        ];
        let mut m = Maint::default();
        let s = select(&m, &managers, &[]);
        // safe: winget a+b (ids), apt (all); winupdate can't target, has a driver → skipped; npm major → skipped
        assert_eq!(s.len(), 2);
        assert_eq!(s[0].1, Some(vec!["a".to_string(), "b".to_string()]));
        assert_eq!((s[1].0.as_str(), s[1].1.is_none()), ("apt", true));
        m.policy = "security".into();
        m.scope = "drivers".into();
        let s = select(&m, &managers, &[]);
        assert!(s.is_empty(), "winupdate can't pick only the security one");
        m.policy = "off".into();
        m.scope = "all".into();
        let s = select(&m, &managers, &["apt".into()]);
        assert_eq!(s.iter().map(|x| x.0.as_str()).collect::<Vec<_>>(), vec!["winget", "npm"]);
        let (count, restarts, pause) = estimate(&m, &s);
        assert_eq!((count, restarts, pause), (3, 0, 1));
        let only = vec![mgr("winupdate", false, vec![sec, drv])];
        m.scope = "drivers".into();
        let s = select(&m, &only, &[]);
        let (count, restarts, pause) = estimate(&m, &s);
        assert_eq!((count, restarts, pause), (2, 1, 7)); // (2·25 + 240 + 150) s ≈ 7.3 min
    }

    #[test]
    fn schedule() {
        let mut m = Maint { enabled: true, at: "03:00".into(), ..Default::default() };
        let now = now_ms();
        let n = next_ms(&m, now).unwrap();
        assert!(n > now && n <= now + 86_400_000 + 3_600_000);
        m.enabled = false;
        assert_eq!(next_ms(&m, now), None);
        let st = steps(&Maint::default(), 2, 1, 3);
        assert_eq!(st.iter().map(|s| s["id"].as_str().unwrap()).collect::<Vec<_>>(), vec!["wait", "pause", "install", "restart", "resume"]);
        assert_eq!(st[2]["label"], "Install 2 updates");
    }
}
