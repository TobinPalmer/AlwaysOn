//! Package managers: winget, Windows Update, apt (WSL), cargo, npm/pnpm, rustup, agy, brew (mac).
//! Lists upgrades, runs upgrade/install/uninstall jobs with logs streamed on `packages.log`.
mod maint;
pub mod managers;
pub mod parse;
pub mod platform;

use ao_core::actions::spec;
use ao_core::timeline::Level;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, Query, State};
use axum::routing::{get, post};
use axum::Json;
use managers::{Manager, MgrFeatures, Side, Step};
use parking_lot::{Mutex, RwLock};
use parse::{SearchHit, Update};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

// ---------------------------------------------------------------------------------------------
// config

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PackagesConfig {
    /// Background check cadence in hours (0 = never).
    pub check_interval_hours: f64,
    /// Delay before the first check after the agent starts.
    pub boot_delay_s: u64,
    /// Manager ids to ignore entirely (e.g. `["pnpm-wsl"]`).
    pub disabled: Vec<String>,
    /// `winget upgrade --include-unknown`.
    pub winget_include_unknown: bool,
    /// Include Windows Update in `packages.upgrade_all`.
    pub upgrade_all_includes_windows_update: bool,
    /// Per-step timeout for jobs (minutes).
    pub job_timeout_min: u64,
}

impl Default for PackagesConfig {
    fn default() -> Self {
        Self {
            check_interval_hours: 6.0,
            boot_delay_s: 120,
            disabled: vec![],
            winget_include_unknown: false,
            upgrade_all_includes_windows_update: false,
            job_timeout_min: 60,
        }
    }
}

fn cfg(ctx: &Ctx) -> PackagesConfig {
    ctx.module_config("packages")
}

// ---------------------------------------------------------------------------------------------
// state

#[derive(Debug, Clone, Serialize, Default)]
pub struct MgrStatus {
    pub id: String,
    pub name: String,
    pub side: Option<Side>,
    pub available: bool,
    pub checking: bool,
    pub updates: Vec<Update>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub last_check_ms: Option<i64>,
    pub features: MgrFeatures,
    /// Id of a running job for this manager.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub busy_job: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum JobStatus {
    Running,
    Success,
    Partial,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepResult {
    pub label: String,
    pub pkgs: Vec<String>,
    pub ok: bool,
    pub code: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobInfo {
    pub id: String,
    pub manager: String,
    /// `upgrade | install | uninstall`
    pub kind: String,
    pub ids: Vec<String>,
    pub status: JobStatus,
    pub started_ms: i64,
    pub finished_ms: Option<i64>,
    pub steps_total: usize,
    pub steps_done: usize,
    pub current: Option<String>,
    pub results: Vec<StepResult>,
    /// Last lines of output.
    #[serde(default)]
    pub log_tail: Vec<String>,
}

struct Job {
    info: Mutex<JobInfo>,
    log: Mutex<VecDeque<String>>,
    cancel: tokio::sync::Notify,
    done: tokio::sync::watch::Sender<bool>,
}

const LOG_CAP: usize = 3000;

struct PkgState {
    managers: Vec<Arc<dyn Manager>>,
    status: RwLock<BTreeMap<String, MgrStatus>>,
    jobs: RwLock<BTreeMap<String, Arc<Job>>>,
    history: Mutex<Vec<JobInfo>>,
    last_check_ms: Mutex<Option<i64>>,
    upgrade_all_running: Mutex<bool>,
    /// `POST /packages/upgrade_all/cancel`: stop after the current manager's job (which is cancelled too).
    upgrade_all_cancel: Mutex<bool>,
    /// Job id of the manager `upgrade_all` is working on.
    upgrade_all_job: Mutex<Option<String>>,
}

static STATE: OnceLock<Arc<PkgState>> = OnceLock::new();

fn new_state(include_unknown: bool) -> Arc<PkgState> {
    let managers = managers::all(include_unknown);
    let status = managers
        .iter()
        .map(|m| {
            (m.id().to_string(), MgrStatus { id: m.id().into(), name: m.name().into(), side: Some(m.side()), features: m.features(), ..Default::default() })
        })
        .collect();
    Arc::new(PkgState {
        managers,
        status: RwLock::new(status),
        jobs: Default::default(),
        history: Mutex::new(vec![]),
        last_check_ms: Mutex::new(None),
        upgrade_all_running: Mutex::new(false),
        upgrade_all_cancel: Mutex::new(false),
        upgrade_all_job: Mutex::new(None),
    })
}

fn st() -> &'static Arc<PkgState> {
    STATE.get_or_init(|| new_state(false))
}

fn history_file(ctx: &Ctx) -> std::path::PathBuf {
    ctx.paths().sub("packages").join("history.json")
}

fn save_history(ctx: &Ctx) {
    let h = st().history.lock().clone();
    if let Ok(s) = serde_json::to_string_pretty(&h) {
        let _ = std::fs::write(history_file(ctx), s);
    }
}

// ---------------------------------------------------------------------------------------------
// ignored updates ("skip this version" / "never update")

/// An update the user chose to skip. `version: None` = every version of the package.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Ignored {
    pub manager: String,
    pub id: String,
    pub name: String,
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latest: Option<String>,
    pub since_ms: i64,
}

static IGNORED: Mutex<Vec<Ignored>> = Mutex::new(Vec::new());
static IGNORED_FILE: OnceLock<std::path::PathBuf> = OnceLock::new();

pub fn is_ignored(list: &[Ignored], mgr: &str, u: &Update) -> bool {
    list.iter().any(|g| g.manager == mgr && g.id == u.id && g.version.as_deref().is_none_or(|v| v == u.latest))
}

/// Manager statuses with ignored updates removed: what the phone sees and what upgrades act on.
pub(crate) fn visible_managers() -> Vec<MgrStatus> {
    let ig = IGNORED.lock().clone();
    st().status
        .read()
        .values()
        .cloned()
        .map(|mut m| {
            let id = m.id.clone();
            m.updates.retain(|u| !is_ignored(&ig, &id, u));
            m
        })
        .collect()
}

fn save_ignored() {
    if let Some(p) = IGNORED_FILE.get() {
        if let Ok(s) = serde_json::to_string_pretty(&*IGNORED.lock()) {
            let _ = std::fs::write(p, s);
        }
    }
}

fn manager(ctx: &Ctx, id: &str) -> ApiResult<Arc<dyn Manager>> {
    if cfg(ctx).disabled.iter().any(|d| d == id) {
        return Err(ApiError::unsupported(format!("package manager {id} is disabled in config")));
    }
    st().managers.iter().find(|m| m.id() == id).cloned().ok_or_else(|| ApiError::NotFound(format!("package manager {id}")))
}

fn snapshot(ctx: &Ctx) -> Value {
    let disabled = cfg(ctx).disabled;
    let order: Vec<&str> = st().managers.iter().map(|m| m.id()).collect();
    let mut managers: Vec<MgrStatus> = visible_managers().into_iter().filter(|m| !disabled.contains(&m.id)).collect();
    managers.sort_by_key(|m| order.iter().position(|o| *o == m.id).unwrap_or(99));
    let mut jobs: Vec<JobInfo> = st().jobs.read().values().map(|j| j.info.lock().clone()).collect();
    jobs.sort_by_key(|j| std::cmp::Reverse(j.started_ms));
    let job = jobs.iter().find(|j| j.status == JobStatus::Running).or(jobs.first()).cloned();
    let total: usize = managers.iter().filter(|m| m.available).map(|m| m.updates.len()).sum();
    let checking = managers.iter().any(|m| m.checking);
    let sys = SYS.lock().clone();
    json!({
        "managers": managers,
        "total_updates": total,
        "last_check_ms": *st().last_check_ms.lock(),
        "checking": checking,
        "job": job.map(|j| json!({"id": j.id, "manager": j.manager, "kind": j.kind, "status": j.status, "started_ms": j.started_ms,
            "finished_ms": j.finished_ms, "steps_total": j.steps_total, "steps_done": j.steps_done, "current": j.current})),
        "jobs": jobs.into_iter().map(|mut j| { j.log_tail.clear(); j }).collect::<Vec<_>>(),
        "upgrade_all_running": *st().upgrade_all_running.lock(),
        "ignored": *IGNORED.lock(),
        "policy": maint::get(ctx).policy,
        "maintenance": maint::view(ctx),
        "restore_point": {"supported": platform::RESTORE_POINTS, "last_ms": sys.restore_last},
        "disk": sys.disk.map(|(drive, free)| json!({"drive": drive, "free_bytes": free})),
        "winupdate_paused_until_ms": sys.wu_paused,
    })
}

/// Slow-changing system facts, refreshed in the background (`snapshot` is sync).
#[derive(Debug, Clone, Default)]
struct SysInfo {
    restore_last: Option<i64>,
    disk: Option<(String, u64)>,
    wu_paused: Option<i64>,
}

static SYS: Mutex<SysInfo> = Mutex::new(SysInfo { restore_last: None, disk: None, wu_paused: None });

async fn refresh_sys(ctx: &Ctx) {
    let (restore_last, disk, wu_paused) = tokio::join!(platform::restore_point_last(), platform::disk_free(), platform::winupdate_paused_until());
    *SYS.lock() = SysInfo { restore_last, disk, wu_paused };
    publish(ctx);
}

fn publish(ctx: &Ctx) {
    ctx.hub().publish("packages", snapshot(ctx));
}

fn alert(ctx: &Ctx, level: &str, title: &str, body: &str) {
    ctx.hub().emit("alert", json!({"level": level, "title": title, "body": body, "source": "packages"}));
}

// ---------------------------------------------------------------------------------------------
// checking

async fn check_one(ctx: &Ctx, m: Arc<dyn Manager>) {
    let id = m.id().to_string();
    {
        let mut s = st().status.write();
        if let Some(e) = s.get_mut(&id) {
            if e.checking {
                return;
            }
            e.checking = true;
        }
    }
    publish(ctx);
    let available = m.detect(ctx).await;
    let (res, version) = if available {
        let v = m.version(ctx).await;
        (Some(m.check(ctx).await), v)
    } else {
        (None, None)
    };
    {
        let mut s = st().status.write();
        if let Some(e) = s.get_mut(&id) {
            e.checking = false;
            e.available = available;
            if version.is_some() {
                e.version = version;
            }
            e.last_check_ms = Some(now_ms());
            match res {
                Some(Ok(mut u)) => {
                    for x in &mut u {
                        parse::annotate(&id, x);
                        // Windows keeps the replaced display driver in the driver store → rollback works
                        x.rollback = x.stops_miner && platform::DRIVER_ROLLBACK;
                    }
                    e.updates = u;
                    e.error = None;
                }
                Some(Err(err)) => {
                    tracing::warn!("packages: {id} check failed: {err}");
                    e.error = Some(err);
                }
                None => {
                    e.updates.clear();
                    e.error = None;
                }
            }
        }
    }
    publish(ctx);
}

/// Check one manager (or all). Emits a timeline entry + alert when new updates appeared.
async fn check(ctx: &Ctx, only: Option<String>) {
    let disabled = cfg(ctx).disabled;
    let key = |m: &MgrStatus, u: &Update| format!("{}|{}|{}", m.id, u.id, u.latest);
    let before: std::collections::HashSet<String> = visible_managers().iter().flat_map(|m| m.updates.iter().map(|u| key(m, u)).collect::<Vec<_>>()).collect();
    let ms: Vec<_> = st()
        .managers
        .iter()
        .filter(|m| only.as_deref().map(|o| o == m.id()).unwrap_or(true) && !disabled.iter().any(|d| d == m.id()))
        .cloned()
        .collect();
    futures::future::join_all(ms.into_iter().map(|m| check_one(ctx, m))).await;
    *st().last_check_ms.lock() = Some(now_ms());
    publish(ctx);
    let (new, total, names) = {
        let s = visible_managers();
        let (mut new, mut total, mut names) = (0, 0, Vec::new());
        for m in s.iter().filter(|m| m.available && !disabled.contains(&m.id)) {
            total += m.updates.len();
            for u in &m.updates {
                if !before.contains(&key(m, u)) {
                    new += 1;
                    if names.len() < 6 {
                        names.push(u.name.clone());
                    }
                }
            }
        }
        (new, total, names)
    };
    if new > 0 {
        let title = format!("{total} package update{} available", if total == 1 { "" } else { "s" });
        let body = names.join(", ");
        ctx.timeline().push("packages", Level::Info, title.clone(), Some(body.clone()));
        alert(ctx, "info", &title, &body);
    }
}

fn spawn_check(ctx: &Ctx, only: Option<String>) {
    let ctx = ctx.clone();
    tokio::spawn(async move { check(&ctx, only).await });
}

// ---------------------------------------------------------------------------------------------
// jobs

fn push_line(ctx: &Ctx, job: &Job, line: &str, stream: &str) {
    {
        let mut l = job.log.lock();
        if l.len() >= LOG_CAP {
            l.pop_front();
        }
        l.push_back(line.to_string());
    }
    let id = job.info.lock().id.clone();
    ctx.hub().emit("packages.log", json!({"job": id, "line": line, "stream": stream}));
}

type JobHandle = (String, tokio::sync::watch::Receiver<bool>);

fn start_job(ctx: &Ctx, m: &Arc<dyn Manager>, kind: &str, ids: Vec<String>, steps: Vec<Step>) -> ApiResult<JobHandle> {
    if st().status.read().get(m.id()).is_none() {
        return Err(ApiError::NotFound(m.id().into()));
    }
    start_job_named(ctx, m.id(), m.name(), kind, ids, steps)
}

/// Start a job for a manager id — or for a pseudo-manager without a status entry (`drivers`).
fn start_job_named(ctx: &Ctx, mid: &str, name: &str, kind: &str, ids: Vec<String>, steps: Vec<Step>) -> ApiResult<JobHandle> {
    let mid = mid.to_string();
    if steps.is_empty() {
        return Err(ApiError::bad("nothing to do"));
    }
    let id = uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
    {
        let mut s = st().status.write();
        match s.get_mut(&mid) {
            Some(e) => {
                if let Some(j) = &e.busy_job {
                    return Err(ApiError::Conflict(format!("{name} already has a running job ({j})")));
                }
                e.busy_job = Some(id.clone());
            }
            None => {
                if st().jobs.read().values().any(|j| { let i = j.info.lock(); i.manager == mid && i.status == JobStatus::Running }) {
                    return Err(ApiError::Conflict(format!("{name} already has a running job")));
                }
            }
        }
    }
    let (tx, rx) = tokio::sync::watch::channel(false);
    let n_steps = steps.len();
    let job = Arc::new(Job {
        info: Mutex::new(JobInfo {
            id: id.clone(),
            manager: mid.clone(),
            kind: kind.into(),
            ids,
            status: JobStatus::Running,
            started_ms: now_ms(),
            finished_ms: None,
            steps_total: n_steps,
            steps_done: 0,
            current: None,
            results: vec![],
            log_tail: vec![],
        }),
        log: Mutex::new(VecDeque::new()),
        cancel: tokio::sync::Notify::new(),
        done: tx,
    });
    {
        let mut jobs = st().jobs.write();
        // keep the 20 most recent finished jobs in memory (history keeps the rest)
        let mut fin: Vec<(String, i64)> =
            jobs.iter().filter(|(_, j)| j.info.lock().status != JobStatus::Running).map(|(k, j)| (k.clone(), j.info.lock().started_ms)).collect();
        if fin.len() > 20 {
            fin.sort_by_key(|f| f.1);
            let drop_n = fin.len() - 20;
            for (k, _) in fin.into_iter().take(drop_n) {
                jobs.remove(&k);
            }
        }
        jobs.insert(id.clone(), job.clone());
    }
    let name = name.to_string();
    ctx.timeline().info("packages", format!("{name}: {kind} started ({n_steps} step{})", if n_steps == 1 { "" } else { "s" }));
    publish(ctx);
    let ctx = ctx.clone();
    let timeout = Duration::from_secs(cfg(&ctx).job_timeout_min.max(1) * 60);
    let kind = kind.to_string();
    tokio::spawn(async move {
        let mut cancelled = false;
        for step in steps {
            job.info.lock().current = Some(step.label.clone());
            publish(&ctx);
            push_line(&ctx, &job, &format!("▶ {}", step.label), "meta");
            let code = match step.cmd {
                None => {
                    push_line(&ctx, &job, "skipped", "meta");
                    -1
                }
                Some(c) => {
                    let (j2, ctx3) = (job.clone(), ctx.clone());
                    let run = ao_core::cmd::stream_lines(c, move |line, err| push_line(&ctx3, &j2, line, if err { "stderr" } else { "stdout" }));
                    // dropping `run` kills the child (kill_on_drop)
                    tokio::select! {
                        r = tokio::time::timeout(timeout, run) => match r {
                            Ok(Ok(code)) => code,
                            Ok(Err(e)) => { push_line(&ctx, &job, &format!("failed to start: {e}"), "meta"); -1 }
                            Err(_) => { push_line(&ctx, &job, &format!("timed out after {timeout:?}"), "meta"); -2 }
                        },
                        _ = job.cancel.notified() => { cancelled = true; -3 }
                    }
                }
            };
            let ok = !cancelled && (code == 0 || step.ok_codes.contains(&code));
            push_line(&ctx, &job, &format!("{} exit code {code}", if ok { "✓" } else { "✗" }), "meta");
            {
                let mut i = job.info.lock();
                i.results.push(StepResult { label: step.label.clone(), pkgs: step.pkgs.clone(), ok, code });
                i.steps_done += 1;
            }
            if cancelled {
                push_line(&ctx, &job, "cancelled", "meta");
                break;
            }
        }
        let info = {
            let mut i = job.info.lock();
            let okc = i.results.iter().filter(|r| r.ok).count();
            i.status = if cancelled {
                JobStatus::Cancelled
            } else if okc == i.results.len() {
                JobStatus::Success
            } else if okc > 0 {
                JobStatus::Partial
            } else {
                JobStatus::Failed
            };
            i.finished_ms = Some(now_ms());
            i.current = None;
            i.log_tail = job.log.lock().iter().rev().take(60).rev().cloned().collect();
            i.clone()
        };
        if let Some(e) = st().status.write().get_mut(&info.manager) {
            e.busy_job = None;
        }
        {
            let mut h = st().history.lock();
            h.push(info.clone());
            let n = h.len();
            if n > 200 {
                h.drain(..n - 200);
            }
        }
        save_history(&ctx);
        let okc = info.results.iter().filter(|r| r.ok).count();
        let (level, lvl, title) = match info.status {
            JobStatus::Success => (Level::Success, "success", format!("{name}: {kind} finished")),
            JobStatus::Partial => (Level::Warning, "warning", format!("{name}: {kind} partly failed ({okc}/{} ok)", info.results.len())),
            JobStatus::Cancelled => (Level::Warning, "warning", format!("{name}: {kind} cancelled")),
            _ => (Level::Error, "error", format!("{name}: {kind} failed")),
        };
        let failed: Vec<String> = info.results.iter().filter(|r| !r.ok).map(|r| r.label.clone()).collect();
        let body = if failed.is_empty() { format!("{okc} step(s) ok") } else { format!("Failed: {}", failed.join(", ")) };
        ctx.timeline().push("packages", level, title.clone(), Some(body.clone()));
        alert(&ctx, lvl, &title, &body);
        publish(&ctx);
        // refresh this manager's list, then signal completion
        if let Ok(m) = manager(&ctx, &info.manager) {
            check_one(&ctx, m).await;
        }
        let _ = job.done.send(true);
    });
    Ok((id, rx))
}

/// Known updates of a manager, minus ignored ones.
fn updates_of(id: &str) -> Vec<Update> {
    let ig = IGNORED.lock().clone();
    st().status.read().get(id).map(|e| e.updates.iter().filter(|u| !is_ignored(&ig, id, u)).cloned().collect()).unwrap_or_default()
}

/// Some of this manager's updates are being skipped.
fn has_ignored(id: &str) -> bool {
    let ig = IGNORED.lock();
    st().status.read().get(id).is_some_and(|e| e.updates.iter().any(|u| is_ignored(&ig, id, u)))
}

/// Start an upgrade job. `ids = None` → all known updates of that manager.
fn upgrade(ctx: &Ctx, mid: &str, ids: Option<Vec<String>>) -> ApiResult<JobHandle> {
    let m = manager(ctx, mid)?;
    let updates = updates_of(mid);
    let ids = ids.filter(|v| !v.is_empty());
    let f = m.features();
    if ids.is_none() && updates.is_empty() && f.check {
        return Err(ApiError::bad(format!("{}: no known updates (run a check first)", m.name())));
    }
    if ids.is_none() && updates.is_empty() && has_ignored(mid) {
        return Err(ApiError::bad(format!("{}: every update is on the skip list", m.name())));
    }
    // "everything" must not include skipped updates: name the rest explicitly
    let ids = if ids.is_none() && f.upgrade_selected && has_ignored(mid) { Some(updates.iter().map(|u| u.id.clone()).collect()) } else { ids };
    let ids = if f.upgrade_selected { ids } else { None };
    let steps = m.upgrade(ctx, ids.as_deref(), &updates)?;
    let list = ids.unwrap_or_else(|| updates.iter().map(|u| u.id.clone()).collect());
    start_job(ctx, &m, "upgrade", list, steps)
}

/// Upgrade every manager with updates, one manager at a time.
fn upgrade_all(ctx: &Ctx) -> ApiResult<Vec<String>> {
    let c = cfg(ctx);
    let targets: Vec<String> = visible_managers()
        .iter()
        .filter(|m| m.available && !m.updates.is_empty() && !c.disabled.contains(&m.id))
        // a manager that can't target single packages would also install the skipped ones
        .filter(|m| m.features.upgrade_selected || !has_ignored(&m.id))
        .filter(|m| m.id != "winupdate" || c.upgrade_all_includes_windows_update)
        .map(|m| m.id.clone())
        .collect();
    if targets.is_empty() {
        return Err(ApiError::bad("no updates to install"));
    }
    {
        let mut r = st().upgrade_all_running.lock();
        if *r {
            return Err(ApiError::Conflict("upgrade all is already running".into()));
        }
        *r = true;
    }
    *st().upgrade_all_cancel.lock() = false;
    let ctx = ctx.clone();
    let t2 = targets.clone();
    tokio::spawn(async move {
        publish(&ctx);
        for mid in t2 {
            if *st().upgrade_all_cancel.lock() {
                break;
            }
            match upgrade(&ctx, &mid, None) {
                Ok((id, mut rx)) => {
                    *st().upgrade_all_job.lock() = Some(id);
                    while !*rx.borrow() {
                        if rx.changed().await.is_err() {
                            break;
                        }
                    }
                }
                Err(e) => tracing::warn!("upgrade_all: {mid}: {e}"),
            }
        }
        *st().upgrade_all_job.lock() = None;
        if std::mem::take(&mut *st().upgrade_all_cancel.lock()) {
            ctx.timeline().push("packages", Level::Warning, "Update all cancelled".to_string(), None);
        }
        *st().upgrade_all_running.lock() = false;
        publish(&ctx);
    });
    Ok(targets)
}

// ---------------------------------------------------------------------------------------------
// HTTP

/// HTTP routes, mounted under `/api/v1` (behind auth).
pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/packages", get(h_get))
        .route("/packages/check", post(h_check))
        .route("/packages/upgrade", post(h_upgrade))
        .route("/packages/upgrade_all", post(h_upgrade_all))
        .route("/packages/upgrade_all/cancel", post(h_upgrade_all_cancel))
        .route("/packages/ignore", post(h_ignore).delete(h_unignore_body))
        .route("/packages/ignore/{manager}/{*id}", axum::routing::delete(h_unignore))
        .route("/packages/installed", get(h_installed))
        .route("/packages/winupdate/pause", post(h_wu_pause))
        .route("/packages/jobs", get(h_jobs))
        .route("/packages/jobs/{id}", get(h_job))
        .route("/packages/jobs/{id}/cancel", post(h_cancel))
        .route("/packages/history", get(h_history))
        .route("/packages/search", get(h_search))
        .route("/packages/install", post(h_install))
        .route("/packages/uninstall", post(h_uninstall))
        .route("/packages/maintenance", get(h_maint_get).put(h_maint_put).delete(h_maint_del))
        .route("/packages/restore_point", post(h_restore_point))
        .route("/packages/versions", get(h_versions))
        .route("/packages/rollback", post(h_rollback))
}

async fn h_get(State(ctx): State<Ctx>) -> Json<Value> {
    Json(snapshot(&ctx))
}

#[derive(Deserialize, Default)]
struct CheckReq {
    manager: Option<String>,
    #[serde(default)]
    wait: bool,
}

async fn h_check(State(ctx): State<Ctx>, body: Option<Json<CheckReq>>) -> ApiResult<Json<Value>> {
    let req = body.map(|b| b.0).unwrap_or_default();
    if let Some(m) = &req.manager {
        manager(&ctx, m)?;
    }
    if req.wait {
        check(&ctx, req.manager).await;
        return Ok(Json(snapshot(&ctx)));
    }
    spawn_check(&ctx, req.manager);
    Ok(Json(json!({"ok": true, "started": true})))
}

#[derive(Deserialize)]
struct UpgradeReq {
    manager: String,
    ids: Option<Vec<String>>,
}

async fn h_upgrade(State(ctx): State<Ctx>, Json(req): Json<UpgradeReq>) -> ApiResult<Json<Value>> {
    let (job, _) = upgrade(&ctx, &req.manager, req.ids)?;
    Ok(Json(json!({"job": job})))
}

async fn h_upgrade_all(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let managers = upgrade_all(&ctx)?;
    Ok(Json(json!({"ok": true, "managers": managers})))
}

/// Stop `upgrade_all`: cancels the running manager job and skips the managers still queued.
async fn h_upgrade_all_cancel(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    if !*st().upgrade_all_running.lock() {
        return Err(ApiError::Conflict("update all isn't running".into()));
    }
    *st().upgrade_all_cancel.lock() = true;
    let job = st().upgrade_all_job.lock().clone();
    let mut cancelled = None;
    if let Some(j) = job.and_then(|id| st().jobs.read().get(&id).cloned()) {
        if j.info.lock().status == JobStatus::Running {
            j.cancel.notify_one();
            cancelled = Some(j.info.lock().id.clone());
        }
    }
    publish(&ctx);
    Ok(Json(json!({"ok": true, "cancelled_job": cancelled})))
}

#[derive(Deserialize)]
struct IgnoreReq {
    manager: String,
    id: String,
    /// `null` / missing = never update this package; a version = skip just that one.
    #[serde(default)]
    version: Option<String>,
}

fn ignore(ctx: &Ctx, r: IgnoreReq) -> ApiResult<Ignored> {
    if st().managers.iter().all(|m| m.id() != r.manager) {
        return Err(ApiError::NotFound(format!("package manager {}", r.manager)));
    }
    if r.id.trim().is_empty() || r.id.len() > 300 {
        return Err(ApiError::bad("id required"));
    }
    let up = st().status.read().get(&r.manager).and_then(|m| m.updates.iter().find(|u| u.id == r.id).cloned());
    let g = Ignored {
        manager: r.manager.clone(),
        id: r.id.clone(),
        name: up.as_ref().map(|u| u.name.clone()).unwrap_or_else(|| r.id.clone()),
        version: r.version.filter(|v| !v.trim().is_empty()),
        latest: up.map(|u| u.latest),
        since_ms: now_ms(),
    };
    {
        let mut l = IGNORED.lock();
        l.retain(|x| !(x.manager == g.manager && x.id == g.id));
        l.insert(0, g.clone());
    }
    save_ignored();
    publish(ctx);
    Ok(g)
}

fn unignore(ctx: &Ctx, manager: &str, id: &str) -> Json<Value> {
    let removed = {
        let mut l = IGNORED.lock();
        let n = l.len();
        l.retain(|x| !(x.manager == manager && x.id == id));
        n != l.len()
    };
    if removed {
        save_ignored();
        publish(ctx);
    }
    Json(json!({"ok": true, "removed": removed}))
}

/// `POST /packages/ignore {manager, id, version?}` → `{ok, ignored}`.
async fn h_ignore(State(ctx): State<Ctx>, Json(r): Json<IgnoreReq>) -> ApiResult<Json<Value>> {
    let g = ignore(&ctx, r)?;
    Ok(Json(json!({"ok": true, "ignored": g})))
}

async fn h_unignore(State(ctx): State<Ctx>, Path((manager, id)): Path<(String, String)>) -> Json<Value> {
    unignore(&ctx, &manager, &id)
}

/// `DELETE /packages/ignore {manager, id}` (same as the path form).
async fn h_unignore_body(State(ctx): State<Ctx>, Json(r): Json<IgnoreReq>) -> Json<Value> {
    unignore(&ctx, &r.manager, &r.id)
}

#[derive(Deserialize)]
struct InstalledQ {
    manager: Option<String>,
}

/// `GET /packages/installed?manager=` (default winget/brew/apt — the first available) → `InstalledApp[]`.
async fn h_installed(State(ctx): State<Ctx>, Query(q): Query<InstalledQ>) -> ApiResult<Json<Vec<parse::InstalledApp>>> {
    let mid = match q.manager.filter(|m| !m.is_empty()) {
        Some(m) => m,
        None => ["winget", "brew", "apt"]
            .into_iter()
            .find(|id| st().status.read().get(*id).is_some_and(|m| m.available))
            .ok_or_else(|| ApiError::bad("manager required"))?
            .to_string(),
    };
    let m = manager(&ctx, &mid)?;
    if !st().status.read().get(&mid).is_some_and(|s| s.available) {
        return Err(ApiError::Conflict(format!("{} isn't available on this PC", m.name())));
    }
    let mut v = m.installed(&ctx).await?;
    parse::sort_installed(&mut v);
    Ok(Json(v))
}

#[derive(Deserialize)]
struct WuPauseReq {
    #[serde(default)]
    days: f64,
}

/// `POST /packages/winupdate/pause {days}` (0 = resume, max 35) → `{ok, paused_until_ms}`. Writes the
/// same values as Settings → Windows Update → Pause; needs an elevated agent (never elevates).
async fn h_wu_pause(State(ctx): State<Ctx>, Json(r): Json<WuPauseReq>) -> ApiResult<Json<Value>> {
    if !(0.0..=35.0).contains(&r.days) || r.days.fract() != 0.0 {
        return Err(ApiError::bad("days must be a whole number 0–35"));
    }
    if !platform::WU_PAUSE {
        return Err(ApiError::unsupported("pausing Windows Update is a Windows feature"));
    }
    let until = platform::winupdate_pause(r.days as u32).await.map_err(ApiError::Conflict)?;
    SYS.lock().wu_paused = until;
    let what = if r.days == 0.0 { "Windows Update resumed".to_string() } else { format!("Windows Update paused for {} days", r.days) };
    ctx.timeline().info("packages", what);
    publish(&ctx);
    Ok(Json(json!({"ok": true, "paused_until_ms": until})))
}

async fn h_jobs() -> Json<Value> {
    let mut jobs: Vec<JobInfo> = st().jobs.read().values().map(|j| j.info.lock().clone()).collect();
    jobs.sort_by_key(|j| std::cmp::Reverse(j.started_ms));
    Json(json!(jobs))
}

#[derive(Deserialize)]
struct TailQ {
    tail: Option<usize>,
}

async fn h_job(Path(id): Path<String>, Query(q): Query<TailQ>) -> ApiResult<Json<Value>> {
    let tail = q.tail.unwrap_or(400).min(LOG_CAP);
    let job = st().jobs.read().get(&id).cloned();
    if let Some(j) = job {
        let mut info = j.info.lock().clone();
        info.log_tail = j.log.lock().iter().rev().take(tail).rev().cloned().collect();
        return Ok(Json(json!(info)));
    }
    if let Some(h) = st().history.lock().iter().find(|h| h.id == id) {
        return Ok(Json(json!(h)));
    }
    Err(ApiError::NotFound(format!("job {id}")))
}

async fn h_cancel(Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let j = st().jobs.read().get(&id).cloned().ok_or_else(|| ApiError::NotFound(format!("job {id}")))?;
    if j.info.lock().status != JobStatus::Running {
        return Err(ApiError::Conflict("job is not running".into()));
    }
    j.cancel.notify_one();
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
struct HistQ {
    limit: Option<usize>,
}

async fn h_history(Query(q): Query<HistQ>) -> Json<Value> {
    let h = st().history.lock();
    let n = q.limit.unwrap_or(50);
    Json(json!(h.iter().rev().take(n).cloned().collect::<Vec<_>>()))
}

#[derive(Deserialize)]
struct SearchQ {
    manager: String,
    q: String,
}

async fn h_search(State(ctx): State<Ctx>, Query(q): Query<SearchQ>) -> ApiResult<Json<Vec<SearchHit>>> {
    let m = manager(&ctx, &q.manager)?;
    let query = q.q.trim();
    if query.is_empty() || query.len() > 100 || query.starts_with('-') || query.chars().any(|c| "\"&|<>^%`$;\n\r".contains(c)) {
        return Err(ApiError::bad("bad query"));
    }
    Ok(Json(m.search(&ctx, query).await?))
}

#[derive(Deserialize)]
struct InstallReq {
    manager: String,
    id: String,
    source: Option<String>,
    #[serde(default)]
    confirm: bool,
}

async fn h_install(State(ctx): State<Ctx>, Json(r): Json<InstallReq>) -> ApiResult<Json<Value>> {
    let m = manager(&ctx, &r.manager)?;
    let steps = m.install(&ctx, &r.id, r.source.as_deref())?;
    let (job, _) = start_job(&ctx, &m, "install", vec![r.id], steps)?;
    Ok(Json(json!({"job": job})))
}

async fn h_uninstall(State(ctx): State<Ctx>, Json(r): Json<InstallReq>) -> ApiResult<Json<Value>> {
    if !r.confirm {
        return Err(ApiError::bad("uninstall is destructive: send confirm: true"));
    }
    let m = manager(&ctx, &r.manager)?;
    let steps = m.uninstall(&ctx, &r.id)?;
    let (job, _) = start_job(&ctx, &m, "uninstall", vec![r.id], steps)?;
    Ok(Json(json!({"job": job})))
}

// ---------------------------------------------------------------------------------------------
// maintenance window, restore point, driver rollback

async fn h_maint_get(State(ctx): State<Ctx>) -> Json<Value> {
    Json(maint::view(&ctx))
}

async fn h_maint_put(State(ctx): State<Ctx>, Json(b): Json<Value>) -> ApiResult<Json<Value>> {
    Ok(Json(maint::put(&ctx, &b)?))
}

async fn h_maint_del(State(ctx): State<Ctx>) -> Json<Value> {
    Json(maint::disable(&ctx))
}

/// Create a System Restore point (Windows; needs an elevated agent — never elevates).
async fn restore_point(ctx: &Ctx, desc: &str) -> ApiResult<i64> {
    if !platform::RESTORE_POINTS {
        return Err(ApiError::unsupported("restore points are a Windows feature"));
    }
    platform::restore_point_create(desc).await.map_err(ApiError::Conflict)?;
    let ts = now_ms();
    SYS.lock().restore_last = Some(ts);
    ctx.timeline().info("packages", "Restore point created");
    publish(ctx);
    Ok(ts)
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RestoreReq {
    description: Option<String>,
}

async fn h_restore_point(State(ctx): State<Ctx>, body: axum::body::Bytes) -> ApiResult<Json<Value>> {
    let d = serde_json::from_slice::<RestoreReq>(&body).ok().and_then(|b| b.description).filter(|d| !d.trim().is_empty() && d.len() <= 200).unwrap_or_else(|| "AlwaysOn: before updates".into());
    let ts = restore_point(&ctx, &d).await?;
    Ok(Json(json!({"ok": true, "ts": ts})))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct DriverQ {
    /// Kernel module from a crash / timeline entry (`nvlddmkm.sys`).
    module: Option<String>,
    /// `nvidia | amd | intel` (or a manufacturer name).
    vendor: Option<String>,
    /// Alias for `vendor` (the phone passes the driver row's manager id).
    manager: Option<String>,
    version: Option<String>,
    confirm: bool,
}

impl DriverQ {
    fn vendor(&self) -> Option<&str> {
        self.vendor.as_deref().or(self.manager.as_deref()).filter(|v| platform::vendor_key(v).is_some())
    }
}

async fn driver_device(q: &DriverQ) -> ApiResult<platform::DriverDevice> {
    if !platform::DRIVER_ROLLBACK {
        return Err(ApiError::unsupported("driver history / rollback needs the Windows driver store"));
    }
    if q.module.is_none() && q.vendor().is_none() {
        return Err(ApiError::bad("module (e.g. nvlddmkm.sys) or vendor (nvidia|amd|intel) required"));
    }
    if q.module.as_deref().is_some_and(|m| platform::module_service(m).is_none()) {
        return Err(ApiError::bad("bad module name"));
    }
    platform::driver_devices(q.module.as_deref(), q.vendor()).await.into_iter().next().ok_or_else(|| ApiError::NotFound("no device uses that driver".into()))
}

async fn h_versions(Query(q): Query<DriverQ>) -> ApiResult<Json<Value>> {
    let d = driver_device(&q).await?;
    Ok(Json(json!(platform::version_entries(&d))))
}

struct Rollback {
    job: JobHandle,
    device: String,
    from: String,
    to: String,
}

/// Roll a device back to the previous driver package in the driver store: remove the current
/// package (`pnputil /delete-driver oemNN.inf /uninstall`) so Windows reinstalls the best remaining
/// one — the same end state as Device Manager's "Roll Back Driver".
async fn rollback(ctx: &Ctx, q: &DriverQ) -> ApiResult<Rollback> {
    let d = driver_device(q).await?;
    let (cur, prev) = platform::rollback_target(&d).map_err(ApiError::Conflict)?;
    if let Some(v) = q.version.as_deref().filter(|v| !v.is_empty()) {
        if v != prev.version {
            return Err(ApiError::Conflict(format!("Windows can only fall back to {} (the next package in the driver store), not {v}", prev.version)));
        }
    }
    if !platform::elevated().await {
        return Err(ApiError::Conflict("Rolling back a driver needs administrator rights and the agent isn't elevated. AlwaysOn won't elevate itself: use Device Manager → Roll Back Driver on the PC.".into()));
    }
    let cmd = platform::driver_delete_cmd(&cur.inf).ok_or_else(|| ApiError::bad(format!("{} isn't a removable driver package", cur.inf)))?;
    let label = format!("Roll back {}: {} → {}", d.description, cur.version, prev.version);
    // 3010 = done, restart required
    let steps = vec![Step { label, cmd: Some(cmd), pkgs: vec![cur.inf.clone()], ok_codes: vec![3010] }];
    let job = start_job_named(ctx, "drivers", "Drivers", "rollback", vec![d.description.clone()], steps)?;
    Ok(Rollback { job, device: d.description, from: cur.version, to: prev.version })
}

async fn h_rollback(State(ctx): State<Ctx>, Json(q): Json<DriverQ>) -> ApiResult<Json<Value>> {
    if !q.confirm {
        return Err(ApiError::bad("rolling back a driver uninstalls the current one: send confirm: true"));
    }
    let r = rollback(&ctx, &q).await?;
    Ok(Json(json!({"job": r.job.0, "device": r.device, "from": r.from, "to": r.to})))
}

// ---------------------------------------------------------------------------------------------
// start

/// Register actions/capabilities and spawn background tasks. Must return quickly.
pub async fn start(ctx: Ctx) {
    let c = cfg(&ctx);
    let _ = STATE.set(new_state(c.winget_include_unknown));
    if let Ok(text) = std::fs::read_to_string(history_file(&ctx)) {
        if let Ok(h) = serde_json::from_str::<Vec<JobInfo>>(&text) {
            *st().history.lock() = h;
        }
    }
    let ig_path = ctx.paths().sub("packages").join("ignored.json");
    if let Some(v) = std::fs::read_to_string(&ig_path).ok().and_then(|t| serde_json::from_str::<Vec<Ignored>>(&t).ok()) {
        *IGNORED.lock() = v;
    }
    let _ = IGNORED_FILE.set(ig_path);
    ctx.set_cap("packages", true);
    ctx.set_cap("packages_ignore", true);
    ctx.set_cap("packages_installed", true);
    ctx.set_cap("winupdate_pause", platform::WU_PAUSE);
    ctx.set_cap("packages_maintenance", true);
    ctx.set_cap("restore_point", platform::RESTORE_POINTS);
    ctx.set_cap("driver_rollback", platform::DRIVER_ROLLBACK);
    publish(&ctx);
    register_actions(&ctx);
    maint::spawn(&ctx);
    let ctx3 = ctx.clone();
    tokio::spawn(async move {
        loop {
            refresh_sys(&ctx3).await;
            tokio::time::sleep(Duration::from_secs(600)).await;
        }
    });

    let ctx2 = ctx.clone();
    tokio::spawn(async move {
        // quick availability pass so the UI knows which managers exist before the first check
        for m in st().managers.clone() {
            let a = m.detect(&ctx2).await;
            if let Some(e) = st().status.write().get_mut(m.id()) {
                e.available = a;
            }
        }
        publish(&ctx2);
        tokio::time::sleep(Duration::from_secs(cfg(&ctx2).boot_delay_s)).await;
        loop {
            let h = cfg(&ctx2).check_interval_hours;
            if h <= 0.0 {
                tokio::time::sleep(Duration::from_secs(3600)).await;
                continue;
            }
            check(&ctx2, None).await;
            tokio::time::sleep(Duration::from_secs_f64((h * 3600.0).max(600.0))).await;
        }
    });
}

async fn maint_wait(mut rx: tokio::sync::watch::Receiver<bool>) {
    while !*rx.borrow() {
        if rx.changed().await.is_err() {
            break;
        }
    }
}

fn register_actions(ctx: &Ctx) {
    let a = ctx.actions();
    a.register(spec("packages.check", "Check for package updates").args(json!({"manager": "optional manager id (winget, apt, cargo, npm, …)"})), |ctx, args| async move {
        let m = args.get("manager").and_then(|v| v.as_str()).map(String::from);
        if let Some(id) = &m {
            manager(&ctx, id)?;
        }
        check(&ctx, m).await;
        let s = snapshot(&ctx);
        let summary: Vec<Value> = s["managers"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter(|m| m["available"] == true)
                    .map(|m| json!({"id": m["id"], "updates": m["updates"].as_array().map(|u| u.iter().map(|u| json!(format!("{} {} → {}", u["name"].as_str().unwrap_or(""), u["current"].as_str().unwrap_or(""), u["latest"].as_str().unwrap_or("")))).collect::<Vec<_>>()), "error": m["error"]}))
                    .collect()
            })
            .unwrap_or_default();
        Ok(json!({"total_updates": s["total_updates"], "managers": summary}))
    });
    a.register(
        spec("packages.upgrade", "Upgrade packages of one package manager")
            .args(json!({"manager": "winget|winupdate|apt|cargo|npm|pnpm|rustup|agy (+ -wsl variants on Windows)", "ids": "optional list of package ids (default: all updates of that manager)"})),
        |ctx, args| async move {
            let m = args.get("manager").and_then(|v| v.as_str()).ok_or_else(|| ApiError::bad("manager required"))?.to_string();
            let ids: Option<Vec<String>> = args.get("ids").and_then(|v| serde_json::from_value(v.clone()).ok());
            let (job, _) = upgrade(&ctx, &m, ids)?;
            Ok(json!({"job": job}))
        },
    );
    a.register(spec("packages.upgrade_all", "Upgrade all packages on every package manager").danger(), |ctx, _| async move {
        let managers = upgrade_all(&ctx)?;
        Ok(json!({"managers": managers}))
    });
    a.register(spec("packages.restore_point", "Create a Windows System Restore point (needs an elevated agent)"), |ctx, args| async move {
        let d = args.get("description").and_then(|v| v.as_str()).unwrap_or("AlwaysOn restore point").chars().take(200).collect::<String>();
        let ts = restore_point(&ctx, &d).await?;
        Ok(json!({"ok": true, "ts": ts}))
    });
    a.register(
        spec("driver.rollback", "Roll a driver back to the previous version in the driver store (removes the current package)")
            .args(json!({"module": "kernel module from the crash, e.g. nvlddmkm.sys", "vendor": "optional: nvidia|amd|intel"}))
            .danger(),
        |ctx, args| async move {
            let q = DriverQ {
                module: args.get("module").and_then(|v| v.as_str()).map(String::from),
                vendor: args.get("vendor").and_then(|v| v.as_str()).map(String::from),
                ..Default::default()
            };
            let r = rollback(&ctx, &q).await?;
            let (id, rx) = r.job;
            maint_wait(rx).await;
            let ok = st().history.lock().iter().rev().find(|j| j.id == id).is_some_and(|j| j.status == JobStatus::Success);
            Ok(json!({"ok": ok, "from": r.from, "to": r.to, "device": r.device, "job": id}))
        },
    );
}
