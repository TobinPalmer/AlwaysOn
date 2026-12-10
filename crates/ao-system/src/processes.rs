//! Process list and kill.
use std::collections::HashMap;
use std::time::Duration;

use ao_core::actions::spec;
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, Query, State};
use axum::routing::{get, post};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sysinfo::{Pid, ProcessesToUpdate};

use crate::telemetry::with_sys;
use crate::util::{args, blocking, round, secs_to_ms};

#[derive(Debug, Clone, Serialize)]
pub struct ProcInfo {
    pub pid: u32,
    pub parent: Option<u32>,
    pub name: String,
    /// % of the whole machine (0-100).
    pub cpu: f64,
    /// Resident memory, bytes.
    pub mem: u64,
    pub user: Option<String>,
    pub exe: Option<String>,
    pub start_time_ms: Option<i64>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProcGroup {
    pub name: String,
    pub count: usize,
    pub cpu: f64,
    pub mem: u64,
    pub pids: Vec<u32>,
    pub exe: Option<String>,
    pub user: Option<String>,
}

/// Processes we refuse to kill (killing them bluescreens / logs out / kills the agent).
const PROTECTED: &[&str] = &[
    "system",
    "system idle process",
    "registry",
    "memory compression",
    "secure system",
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "winlogon.exe",
    "services.exe",
    "lsass.exe",
    "lsaiso.exe",
    "fontdrvhost.exe",
    "dwm.exe",
    "svchost.exe",
    "init",
    "systemd",
    "kthreadd",
    "launchd",
    "kernel_task",
    "windowserver",
];

pub fn is_protected(pid: u32, name: &str) -> Option<&'static str> {
    if pid <= 4 {
        return Some("system process");
    }
    if pid == std::process::id() {
        return Some("that's the AlwaysOn agent itself");
    }
    let n = name.to_ascii_lowercase();
    if PROTECTED.contains(&n.as_str()) {
        return Some("critical system process");
    }
    None
}

/// Refresh process data if the telemetry loop hasn't done so recently.
fn fresh(s: &mut crate::telemetry::Sys) {
    if s.last_procs.map(|t| t.elapsed() > Duration::from_millis(1500)).unwrap_or(true) {
        s.refresh_processes();
    }
}

fn snapshot() -> Result<Vec<ProcInfo>, ApiError> {
    with_sys(|s| {
        // Two samples are needed for CPU% the very first time.
        if s.last_procs.is_none() {
            s.refresh_processes();
            std::thread::sleep(Duration::from_millis(300));
        }
        fresh(s);
        let threads = s.sys.cpus().len().max(1) as f64;
        s.sys
            .processes()
            .values()
            .filter(|p| p.pid().as_u32() != 0)
            .map(|p| ProcInfo {
                pid: p.pid().as_u32(),
                parent: p.parent().map(|x| x.as_u32()),
                name: p.name().to_string_lossy().to_string(),
                cpu: round(p.cpu_usage() as f64 / threads, 1),
                mem: p.memory(),
                user: s.user_name(p),
                exe: p.exe().map(|e| e.to_string_lossy().to_string()).filter(|e| !e.is_empty()),
                start_time_ms: (p.start_time() > 0).then(|| secs_to_ms(p.start_time())),
                status: p.status().to_string().to_ascii_lowercase(),
            })
            .collect()
    })
}

/// Process names for pids (used for "apps using the dGPU" messages).
pub fn names_for(pids: &[u32]) -> Vec<String> {
    with_sys(|s| {
        let mut v: Vec<String> = pids
            .iter()
            .filter_map(|p| s.sys.process(Pid::from_u32(*p)).map(|p| p.name().to_string_lossy().to_string()))
            .collect();
        v.sort();
        v.dedup();
        if v.is_empty() {
            v = pids.iter().map(|p| format!("pid {p}")).collect();
        }
        v
    })
    .unwrap_or_default()
}

fn group_key(name: &str) -> String {
    name.strip_suffix(".exe").or_else(|| name.strip_suffix(".EXE")).unwrap_or(name).to_ascii_lowercase()
}

pub fn group(list: &[ProcInfo]) -> Vec<ProcGroup> {
    let mut map: HashMap<String, ProcGroup> = HashMap::new();
    for p in list {
        let g = map.entry(group_key(&p.name)).or_insert_with(|| ProcGroup {
            name: p.name.clone(),
            count: 0,
            cpu: 0.0,
            mem: 0,
            pids: vec![],
            exe: p.exe.clone(),
            user: p.user.clone(),
        });
        g.count += 1;
        g.cpu += p.cpu;
        g.mem += p.mem;
        g.pids.push(p.pid);
        if g.exe.is_none() {
            g.exe = p.exe.clone();
        }
    }
    map.into_values()
        .map(|mut g| {
            g.cpu = round(g.cpu, 1);
            g.pids.sort_unstable();
            g
        })
        .collect()
}

// ───────────────────────────── kill ─────────────────────────────

#[derive(Debug, Serialize)]
pub struct KillResult {
    pub pid: u32,
    pub name: String,
    pub killed: bool,
    pub error: Option<String>,
}

fn kill_pid_blocking(pid: u32, force: bool) -> Result<KillResult, ApiError> {
    with_sys(|s| {
        s.sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[Pid::from_u32(pid)]),
            true,
            sysinfo::ProcessRefreshKind::nothing(),
        );
        let Some(p) = s.sys.process(Pid::from_u32(pid)) else {
            return Err(ApiError::NotFound(format!("process {pid}")));
        };
        let name = p.name().to_string_lossy().to_string();
        if let Some(why) = is_protected(pid, &name) {
            return Err(ApiError::bad(format!("refusing to kill {name} ({pid}): {why}")));
        }
        // Windows has no SIGTERM; `kill()` is TerminateProcess there regardless of `force`.
        let ok = if force || cfg!(windows) {
            p.kill()
        } else {
            p.kill_with(sysinfo::Signal::Term).unwrap_or_else(|| p.kill())
        };
        Ok(KillResult {
            pid,
            name,
            killed: ok,
            error: (!ok).then(|| "kill failed (access denied or process already exited)".to_string()),
        })
    })?
}

pub async fn kill_pid(ctx: &Ctx, pid: u32, force: bool) -> Result<KillResult, ApiError> {
    let r = blocking(move || kill_pid_blocking(pid, force)).await?;
    if r.killed {
        ctx.timeline().warn("processes", format!("Killed {} ({})", r.name, r.pid));
    }
    Ok(r)
}

pub async fn kill_by_name(ctx: &Ctx, name: String, force: bool) -> Result<Value, ApiError> {
    let key = group_key(name.trim());
    if key.is_empty() {
        return Err(ApiError::bad("name is required"));
    }
    let list = blocking(snapshot).await?;
    let pids: Vec<u32> = list.iter().filter(|p| group_key(&p.name) == key).map(|p| p.pid).collect();
    if pids.is_empty() {
        return Err(ApiError::NotFound(format!("no process named {name}")));
    }
    let mut results = vec![];
    for pid in pids {
        match blocking(move || kill_pid_blocking(pid, force)).await {
            Ok(r) => results.push(r),
            Err(ApiError::NotFound(_)) => {}
            Err(e) => return Err(e),
        }
    }
    let killed = results.iter().filter(|r| r.killed).count();
    if killed > 0 {
        ctx.timeline().warn("processes", format!("Killed {killed} × {name}"));
    }
    Ok(json!({ "name": name, "killed": killed, "results": results }))
}

// ───────────────────────────── priority ─────────────────────────────

/// Scheduling priority classes (Windows priority classes; `nice` values on Unix). `realtime` is
/// deliberately not offered: it can starve the input stack and hang the machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    Idle,
    BelowNormal,
    Normal,
    AboveNormal,
    High,
}

impl Priority {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s.trim().to_ascii_lowercase().replace(['-', ' '], "_").as_str() {
            "idle" | "low" => Self::Idle,
            "below_normal" | "below" => Self::BelowNormal,
            "normal" => Self::Normal,
            "above_normal" | "above" => Self::AboveNormal,
            "high" => Self::High,
            _ => return None,
        })
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::BelowNormal => "below_normal",
            Self::Normal => "normal",
            Self::AboveNormal => "above_normal",
            Self::High => "high",
        }
    }
    /// Unix `nice` value used for this class.
    #[cfg_attr(windows, allow(dead_code))]
    pub fn nice(self) -> i32 {
        match self {
            Self::Idle => 19,
            Self::BelowNormal => 10,
            Self::Normal => 0,
            Self::AboveNormal => -5,
            Self::High => -10,
        }
    }
    /// Closest class for a Unix `nice` value.
    #[cfg_attr(windows, allow(dead_code))]
    pub fn from_nice(n: i32) -> Self {
        match n {
            15.. => Self::Idle,
            5..=14 => Self::BelowNormal,
            -2..=4 => Self::Normal,
            -7..=-3 => Self::AboveNormal,
            _ => Self::High,
        }
    }
}

fn proc_name(pid: u32) -> Result<String, ApiError> {
    with_sys(|s| {
        s.sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[Pid::from_u32(pid)]),
            true,
            sysinfo::ProcessRefreshKind::nothing(),
        );
        s.sys.process(Pid::from_u32(pid)).map(|p| p.name().to_string_lossy().to_string())
    })?
    .ok_or_else(|| ApiError::NotFound(format!("process {pid}")))
}

pub async fn get_priority(pid: u32) -> Result<Value, ApiError> {
    let name = blocking(move || proc_name(pid)).await?;
    let p = crate::platform::process_priority(pid).await?;
    Ok(json!({ "pid": pid, "name": name, "priority": p }))
}

pub async fn set_priority(ctx: &Ctx, pid: u32, priority: &str) -> Result<Value, ApiError> {
    let p = Priority::parse(priority)
        .ok_or_else(|| ApiError::bad("priority must be idle | below_normal | normal | above_normal | high"))?;
    let name = blocking(move || proc_name(pid)).await?;
    if let Some(why) = is_protected(pid, &name) {
        return Err(ApiError::bad(format!("refusing to change {name} ({pid}): {why}")));
    }
    crate::platform::set_process_priority(pid, p).await?;
    ctx.timeline().info("processes", format!("Set {name} ({pid}) priority to {}", p.as_str().replace('_', " ")));
    Ok(json!({ "pid": pid, "name": name, "priority": p }))
}

/// `nice` of a process via `ps` (Linux / macOS).
#[cfg(unix)]
pub async fn unix_priority(pid: u32) -> Result<Option<Priority>, ApiError> {
    let out = ao_core::cmd::run("ps", &["-o", "ni=", "-p", &pid.to_string()], Duration::from_secs(5)).await;
    if !out.ok() {
        return Err(ApiError::NotFound(format!("process {pid}")));
    }
    Ok(out.stdout.trim().parse::<i32>().ok().map(Priority::from_nice))
}

/// `renice` a process. Raising priority (negative nice) needs root.
#[cfg(unix)]
pub async fn unix_set_priority(pid: u32, p: Priority) -> Result<(), ApiError> {
    let out = ao_core::cmd::run("renice", &["-n", &p.nice().to_string(), "-p", &pid.to_string()], Duration::from_secs(5)).await;
    if out.ok() {
        return Ok(());
    }
    let err = format!("{}{}", out.stderr.trim(), out.stdout.trim());
    if err.to_ascii_lowercase().contains("permission") {
        return Err(ApiError::bad("permission denied (raising priority needs root)"));
    }
    Err(ApiError::bad(format!("renice failed: {err}")))
}

// ───────────────────────────── live topic ─────────────────────────────

/// Payload of the `processes` hub topic: the top `limit` processes by CPU.
pub fn topic_snapshot(limit: usize) -> Option<Value> {
    let mut all = snapshot().ok()?;
    let total = all.len();
    all.sort_by(|a, b| b.cpu.total_cmp(&a.cpu).then(b.mem.cmp(&a.mem)));
    all.truncate(limit);
    Some(json!({ "ts": ao_core::now_ms(), "total": total, "processes": all }))
}

// ───────────────────────────── HTTP ─────────────────────────────

#[derive(Deserialize)]
struct ListQuery {
    /// cpu | mem | name | pid | start (default cpu)
    sort: Option<String>,
    /// asc | desc (default desc for cpu/mem/start, asc for name/pid)
    order: Option<String>,
    /// Case-insensitive substring of name / exe / pid.
    filter: Option<String>,
    limit: Option<usize>,
    /// Group by app name.
    #[serde(default)]
    group: bool,
}

fn sort_key_desc(sort: &str) -> bool {
    matches!(sort, "cpu" | "mem" | "start" | "count")
}

async fn list(Query(q): Query<ListQuery>) -> ApiResult<Json<Value>> {
    let mut all = blocking(snapshot).await?;
    let total = all.len();
    if let Some(f) = q.filter.as_deref().map(str::trim).filter(|f| !f.is_empty()) {
        let f = f.to_ascii_lowercase();
        all.retain(|p| {
            p.name.to_ascii_lowercase().contains(&f)
                || p.pid.to_string() == f
                || p.exe.as_deref().map(|e| e.to_ascii_lowercase().contains(&f)).unwrap_or(false)
        });
    }
    let sort = q.sort.as_deref().unwrap_or("cpu").to_ascii_lowercase();
    let desc = match q.order.as_deref() {
        Some("asc") => false,
        Some("desc") => true,
        _ => sort_key_desc(&sort),
    };
    let limit = q.limit.unwrap_or(500).clamp(1, 5000);
    if q.group {
        let mut groups = group(&all);
        groups.sort_by(|a, b| {
            let o = match sort.as_str() {
                "mem" => a.mem.cmp(&b.mem),
                "name" => a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()),
                "count" => a.count.cmp(&b.count),
                _ => a.cpu.total_cmp(&b.cpu),
            };
            if desc { o.reverse() } else { o }
        });
        groups.truncate(limit);
        return Ok(Json(json!({ "total": total, "grouped": true, "groups": groups })));
    }
    all.sort_by(|a, b| {
        let o = match sort.as_str() {
            "mem" => a.mem.cmp(&b.mem),
            "name" => a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()),
            "pid" => a.pid.cmp(&b.pid),
            "start" => a.start_time_ms.cmp(&b.start_time_ms),
            _ => a.cpu.total_cmp(&b.cpu),
        };
        if desc { o.reverse() } else { o }
    });
    all.truncate(limit);
    Ok(Json(json!({ "total": total, "grouped": false, "processes": all })))
}

#[derive(Deserialize, Default)]
struct KillBody {
    #[serde(default)]
    force: bool,
}

async fn kill(State(ctx): State<Ctx>, Path(pid): Path<u32>, body: Option<Json<KillBody>>) -> ApiResult<Json<KillResult>> {
    let force = body.map(|b| b.0.force).unwrap_or(false);
    Ok(Json(kill_pid(&ctx, pid, force).await?))
}

#[derive(Deserialize)]
struct KillNameBody {
    name: String,
    #[serde(default)]
    force: bool,
}

async fn kill_name(State(ctx): State<Ctx>, Json(b): Json<KillNameBody>) -> ApiResult<Json<Value>> {
    Ok(Json(kill_by_name(&ctx, b.name, b.force).await?))
}

#[derive(Deserialize)]
struct PriorityBody {
    priority: String,
}

async fn priority_get(Path(pid): Path<u32>) -> ApiResult<Json<Value>> {
    Ok(Json(get_priority(pid).await?))
}

async fn priority_set(State(ctx): State<Ctx>, Path(pid): Path<u32>, Json(b): Json<PriorityBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_priority(&ctx, pid, &b.priority).await?))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/processes", get(list))
        .route("/processes/kill-by-name", post(kill_name))
        .route("/processes/{pid}/kill", post(kill))
        .route("/processes/{pid}/priority", get(priority_get).post(priority_set))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("processes", with_sys(|_| ()).is_ok());
    let a = ctx.actions();
    a.register(
        spec("process.kill", "Kill a process by PID").args(json!({"pid": "number", "force": "bool (optional)"})).danger(),
        |ctx, v| async move {
            #[derive(Deserialize)]
            struct A {
                pid: u32,
                #[serde(default)]
                force: bool,
            }
            let a: A = args(v)?;
            let r = kill_pid(&ctx, a.pid, a.force).await?;
            Ok(serde_json::to_value(r).unwrap_or(Value::Null))
        },
    );
    a.register(
        spec("process.kill_by_name", "Kill every process with this name (e.g. chrome.exe)")
            .args(json!({"name": "string", "force": "bool (optional)"}))
            .danger(),
        |ctx, v| async move {
            let a: KillNameBody = args(v)?;
            kill_by_name(&ctx, a.name, a.force).await
        },
    );
    a.register(
        spec("process.set_priority", "Change a process's CPU priority")
            .args(json!({"pid": "number", "priority": "idle|below_normal|normal|above_normal|high"})),
        |ctx, v| async move {
            #[derive(Deserialize)]
            struct A {
                pid: u32,
                priority: String,
            }
            let a: A = args(v)?;
            set_priority(&ctx, a.pid, &a.priority).await
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, name: &str, cpu: f64, mem: u64) -> ProcInfo {
        ProcInfo {
            pid,
            parent: None,
            name: name.into(),
            cpu,
            mem,
            user: None,
            exe: None,
            start_time_ms: None,
            status: "run".into(),
        }
    }

    #[test]
    fn groups_by_app_name() {
        let g = group(&[p(10, "chrome.exe", 1.0, 100), p(11, "chrome.exe", 2.5, 50), p(12, "code", 0.1, 5)]);
        let chrome = g.iter().find(|g| g.name == "chrome.exe").unwrap();
        assert_eq!(chrome.count, 2);
        assert_eq!(chrome.cpu, 3.5);
        assert_eq!(chrome.mem, 150);
        assert_eq!(chrome.pids, vec![10, 11]);
    }

    #[test]
    fn protects_critical() {
        assert!(is_protected(4, "System").is_some());
        assert!(is_protected(600, "csrss.exe").is_some());
        assert!(is_protected(600, "LSASS.EXE").is_some());
        assert!(is_protected(std::process::id(), "alwayson").is_some());
        assert!(is_protected(1234, "notepad.exe").is_none());
    }

    #[test]
    fn priority_parse_and_nice() {
        assert_eq!(Priority::parse("Below Normal"), Some(Priority::BelowNormal));
        assert_eq!(Priority::parse("above-normal"), Some(Priority::AboveNormal));
        assert_eq!(Priority::parse("realtime"), None);
        for p in [Priority::Idle, Priority::BelowNormal, Priority::Normal, Priority::AboveNormal, Priority::High] {
            assert_eq!(Priority::from_nice(p.nice()), p);
            assert_eq!(Priority::parse(p.as_str()), Some(p));
        }
        assert_eq!(Priority::from_nice(-20), Priority::High);
    }
}
