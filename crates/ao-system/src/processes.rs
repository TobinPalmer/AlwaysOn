//! Process list, details, history / baselines, kill, priority, suspend / resume, efficiency mode, restart.
use std::collections::{HashMap, HashSet};
use std::time::Duration;

use ao_core::actions::spec;
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, Query, State};
use axum::routing::{get, post};
use axum::Json;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sysinfo::{Pid, ProcessesToUpdate, UpdateKind};

use crate::platform::ExeMeta;
use crate::procstats;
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
    /// GPU utilisation % (busiest engine, all adapters). Absent where unsupported.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disk_read_bytes_s: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disk_write_bytes_s: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<Priority>,
    /// The exe's FileDescription ("Steam Web Helper"), once known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Windows 11 efficiency mode.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub efficiency: Option<bool>,
}

/// Pids we suspended (Windows doesn't expose a "suspended" process state cheaply).
static SUSPENDED: Lazy<Mutex<HashSet<u32>>> = Lazy::new(|| Mutex::new(HashSet::new()));
/// Exe metadata by lower-case path.
static META: Lazy<Mutex<HashMap<String, ExeMeta>>> = Lazy::new(|| Mutex::new(HashMap::new()));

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
        let dt = s.proc_dt.map(|d| d.as_secs_f64()).filter(|d| *d > 0.05);
        let meta = META.lock();
        let suspended = SUSPENDED.lock();
        s.sys
            .processes()
            .values()
            .filter(|p| p.pid().as_u32() != 0)
            .map(|p| {
                let pid = p.pid().as_u32();
                let exe = p.exe().map(|e| e.to_string_lossy().to_string()).filter(|e| !e.is_empty());
                let extra = s.proc_extra.get(&pid);
                let du = p.disk_usage();
                let status = if suspended.contains(&pid) { "stop".to_string() } else { p.status().to_string().to_ascii_lowercase() };
                ProcInfo {
                    pid,
                    parent: p.parent().map(|x| x.as_u32()),
                    name: p.name().to_string_lossy().to_string(),
                    cpu: round(p.cpu_usage() as f64 / threads, 1),
                    mem: p.memory(),
                    user: s.user_name(p),
                    description: exe.as_ref().and_then(|e| meta.get(&e.to_ascii_lowercase())).and_then(|m| m.description.clone()),
                    exe,
                    start_time_ms: (p.start_time() > 0).then(|| secs_to_ms(p.start_time())),
                    status,
                    gpu: (!s.proc_gpu.is_empty()).then(|| round(s.proc_gpu.get(&pid).copied().unwrap_or(0.0), 1)),
                    disk_read_bytes_s: dt.map(|d| (du.read_bytes as f64 / d) as u64),
                    disk_write_bytes_s: dt.map(|d| (du.written_bytes as f64 / d) as u64),
                    priority: extra.and_then(|x| x.priority),
                    efficiency: extra.and_then(|x| x.efficiency),
                }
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

// ───────────────────────────── unix helpers (used by platform/linux.rs + macos.rs) ─────────────────────────────

/// SIGSTOP / SIGCONT.
#[cfg(unix)]
pub fn unix_suspend(pid: u32, suspend: bool) -> Result<(), ApiError> {
    let sig = if suspend { sysinfo::Signal::Stop } else { sysinfo::Signal::Continue };
    with_sys(|s| {
        s.sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[Pid::from_u32(pid)]), true, sysinfo::ProcessRefreshKind::nothing());
        let p = s.sys.process(Pid::from_u32(pid)).ok_or_else(|| ApiError::NotFound(format!("process {pid}")))?;
        match p.kill_with(sig) {
            Some(true) => Ok(()),
            Some(false) => Err(ApiError::bad("signal failed (permission denied?)")),
            None => Err(ApiError::unsupported("suspending processes on this OS")),
        }
    })?
}

/// Spawn detached with the original arguments.
#[cfg(unix)]
pub fn unix_relaunch(exe: &str, args: &[String]) -> Result<(), ApiError> {
    let mut c = ao_core::cmd::command(exe);
    c.args(args);
    c.kill_on_drop(false);
    c.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    c.spawn().map_err(|e| ApiError::internal(format!("{exe}: {e}")))?;
    Ok(())
}

/// Threads + nice from `/proc/<pid>/stat` (empty where there is no procfs, e.g. macOS).
#[cfg(unix)]
pub fn unix_process_extras() -> HashMap<u32, crate::platform::ProcExtra> {
    let mut out = HashMap::new();
    let Ok(rd) = std::fs::read_dir("/proc") else { return out };
    for e in rd.flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|s| s.parse::<u32>().ok()) else { continue };
        if let Some(x) = std::fs::read_to_string(e.path().join("stat")).ok().and_then(|s| parse_proc_stat(&s)) {
            out.insert(pid, x);
        }
    }
    out
}

/// `/proc/<pid>/stat`: fields after the `(comm)`; nice is field 19, num_threads field 20.
#[cfg_attr(not(unix), allow(dead_code))]
pub fn parse_proc_stat(s: &str) -> Option<crate::platform::ProcExtra> {
    let rest = &s[s.rfind(')')? + 2..];
    let f: Vec<&str> = rest.split_whitespace().collect();
    // rest starts at field 3 (state), so field n is f[n - 3].
    let nice: i32 = f.get(16)?.parse().ok()?;
    let threads: u32 = f.get(17)?.parse().ok()?;
    Some(crate::platform::ProcExtra { threads: Some(threads), priority: Some(Priority::from_nice(nice)), efficiency: None })
}

// ───────────────────────────── exe metadata ─────────────────────────────

/// CN from an X.500 subject (`CN=Google LLC, O=Google LLC, …`), quotes stripped.
fn subject_cn(subject: &str) -> Option<String> {
    let i = subject.find("CN=")?;
    let rest = &subject[i + 3..];
    let v = if let Some(q) = rest.strip_prefix('"') {
        q.split('"').next().unwrap_or("")
    } else {
        rest.split(',').next().unwrap_or("")
    };
    let v = v.trim();
    (!v.is_empty()).then(|| v.to_string())
}

/// Parse the JSON from `platform::windows::exe_meta` (one object or an array).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_exe_meta(json: &str) -> HashMap<String, ExeMeta> {
    let v: Value = serde_json::from_str(json.trim()).unwrap_or(Value::Null);
    let items = match v {
        Value::Array(a) => a,
        Value::Object(_) => vec![v],
        _ => vec![],
    };
    let s = |o: &Value, k: &str| o.get(k).and_then(Value::as_str).map(str::trim).filter(|x| !x.is_empty()).map(String::from);
    items
        .iter()
        .filter_map(|o| {
            let path = s(o, "path")?.to_ascii_lowercase();
            let status = s(o, "status").unwrap_or_default();
            let signer = if status == "Valid" { s(o, "subject").and_then(|x| subject_cn(&x)) } else { None };
            Some((
                path,
                ExeMeta {
                    description: s(o, "description").or_else(|| s(o, "product")),
                    version: s(o, "version"),
                    signer,
                    signed_known: !status.is_empty() && status != "UnknownError",
                },
            ))
        })
        .collect()
}

/// Metadata for one exe: from the cache, else looked up now.
async fn meta_for(exe: &str) -> ExeMeta {
    let key = exe.to_ascii_lowercase();
    if let Some(m) = META.lock().get(&key) {
        return m.clone();
    }
    let got = crate::platform::exe_meta(&[exe.to_string()]).await;
    let m = got.get(&key).cloned().unwrap_or_default();
    META.lock().insert(key, m.clone());
    m
}

/// Fill the metadata cache for exes seen in the process list, a batch at a time.
async fn warm_meta() {
    let Ok(list) = blocking(snapshot).await else { return };
    let missing: Vec<String> = {
        let m = META.lock();
        let mut seen = HashSet::new();
        list.iter()
            .filter_map(|p| p.exe.clone())
            .filter(|e| !m.contains_key(&e.to_ascii_lowercase()) && seen.insert(e.to_ascii_lowercase()))
            .take(40)
            .collect()
    };
    if missing.is_empty() {
        return;
    }
    let got = crate::platform::exe_meta(&missing).await;
    let mut m = META.lock();
    for e in missing {
        let k = e.to_ascii_lowercase();
        let v = got.get(&k).cloned().unwrap_or_default();
        m.insert(k, v);
    }
}

// ───────────────────────────── suspend / efficiency / restart ─────────────────────────────

fn check_target(pid: u32, verb: &str) -> Result<String, ApiError> {
    let name = proc_name(pid)?;
    if let Some(why) = is_protected(pid, &name) {
        return Err(ApiError::bad(format!("refusing to {verb} {name} ({pid}): {why}")));
    }
    Ok(name)
}

pub async fn set_suspended(ctx: &Ctx, pid: u32, suspend: bool) -> Result<Value, ApiError> {
    let verb = if suspend { "suspend" } else { "resume" };
    let name = blocking(move || check_target(pid, verb)).await?;
    blocking(move || crate::platform::suspend_process(pid, suspend)).await?;
    if suspend {
        SUSPENDED.lock().insert(pid);
    } else {
        SUSPENDED.lock().remove(&pid);
    }
    ctx.timeline().info("processes", format!("{} {name} ({pid})", if suspend { "Suspended" } else { "Resumed" }));
    Ok(json!({ "pid": pid, "name": name, "suspended": suspend }))
}

pub async fn set_efficiency(ctx: &Ctx, pid: u32, on: bool) -> Result<Value, ApiError> {
    let name = blocking(move || check_target(pid, "change")).await?;
    blocking(move || crate::platform::set_efficiency(pid, on)).await?;
    ctx.timeline().info("processes", format!("Efficiency mode {} for {name} ({pid})", if on { "on" } else { "off" }));
    Ok(json!({ "pid": pid, "name": name, "efficiency": on }))
}

fn is_service_account(user: Option<&str>) -> bool {
    matches!(user.map(|u| u.to_ascii_uppercase()).as_deref(), Some("SYSTEM" | "LOCAL SERVICE" | "NETWORK SERVICE" | "ROOT"))
}

/// Quote a command line the way it would be typed.
fn join_cmdline(parts: &[String]) -> String {
    parts
        .iter()
        .map(|a| if a.is_empty() || a.contains(char::is_whitespace) { format!("\"{a}\"") } else { a.clone() })
        .collect::<Vec<_>>()
        .join(" ")
}

fn cmdline_of(pid: u32) -> Option<Vec<String>> {
    with_sys(|s| {
        s.sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[Pid::from_u32(pid)]),
            false,
            sysinfo::ProcessRefreshKind::nothing().with_cmd(UpdateKind::Always),
        );
        let p = s.sys.process(Pid::from_u32(pid))?;
        let v: Vec<String> = p.cmd().iter().map(|a| a.to_string_lossy().to_string()).collect();
        (!v.is_empty()).then_some(v)
    })
    .ok()
    .flatten()
}

/// End every process of the app and start its executable again (as the signed-in user).
pub async fn restart(ctx: &Ctx, pid: u32) -> Result<Value, ApiError> {
    let list = blocking(snapshot).await?;
    let target = list.iter().find(|p| p.pid == pid).cloned().ok_or_else(|| ApiError::NotFound(format!("process {pid}")))?;
    if let Some(why) = is_protected(pid, &target.name) {
        return Err(ApiError::bad(format!("refusing to restart {} ({pid}): {why}", target.name)));
    }
    if is_service_account(target.user.as_deref()) {
        return Err(ApiError::bad(format!("{} runs as {}: restart its service instead", target.name, target.user.clone().unwrap_or_default())));
    }
    let exe = target.exe.clone().ok_or_else(|| ApiError::bad(format!("can't find the executable of {}", target.name)))?;
    let key = group_key(&target.name);
    let family: Vec<&ProcInfo> = list.iter().filter(|p| group_key(&p.name) == key).collect();
    let pids: HashSet<u32> = family.iter().map(|p| p.pid).collect();
    // The app's root process (its parent isn't part of the app) carries the real arguments.
    let root = family.iter().find(|p| p.parent.map(|pp| !pids.contains(&pp)).unwrap_or(true)).map(|p| p.pid).unwrap_or(pid);
    let args: Vec<String> = blocking(move || Ok(cmdline_of(root))).await?.map(|v| v.into_iter().skip(1).collect()).unwrap_or_default();
    for p in &pids {
        let p = *p;
        let _ = blocking(move || kill_pid_blocking(p, true)).await;
    }
    // Give the old instance a moment to release single-instance locks.
    for _ in 0..15 {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let still = blocking(snapshot).await.map(|l| l.iter().any(|p| pids.contains(&p.pid))).unwrap_or(false);
        if !still {
            break;
        }
    }
    crate::platform::relaunch(&exe, &args).await?;
    let mut new_pid = None;
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_millis(400)).await;
        if let Ok(l) = blocking(snapshot).await {
            let fresh: Vec<&ProcInfo> = l.iter().filter(|p| group_key(&p.name) == key && !pids.contains(&p.pid)).collect();
            let fp: HashSet<u32> = fresh.iter().map(|p| p.pid).collect();
            if let Some(r) = fresh.iter().find(|p| p.parent.map(|pp| !fp.contains(&pp)).unwrap_or(true)) {
                new_pid = Some(r.pid);
                break;
            }
        }
    }
    ctx.timeline().info(
        "processes",
        match new_pid {
            Some(n) => format!("Restarted {} ({pid} → {n})", target.name),
            None => format!("Restarted {} (pid {pid}; new instance not seen yet)", target.name),
        },
    );
    Ok(json!({
        "pid": new_pid,
        "name": target.name,
        "restarted": true,
        "previous_pid": pid,
        "args_kept": !cfg!(windows),
    }))
}

// ───────────────────────────── details ─────────────────────────────

pub async fn details(pid: u32) -> Result<Value, ApiError> {
    let list = blocking(snapshot).await?;
    let p = list.iter().find(|p| p.pid == pid).cloned().ok_or_else(|| ApiError::NotFound(format!("process {pid}")))?;
    let parent_name = p.parent.and_then(|pp| list.iter().find(|x| x.pid == pp).map(|x| x.name.clone()));
    let (cmd, handles, threads) = blocking(move || {
        let threads = with_sys(|s| s.proc_extra.get(&pid).and_then(|x| x.threads)).ok().flatten();
        Ok((cmdline_of(pid), crate::platform::process_handles(pid), threads))
    })
    .await?;
    let meta = match &p.exe {
        Some(e) => Some(meta_for(e).await),
        None => None,
    };
    let mut v = json!({
        "pid": p.pid,
        "name": p.name,
        "parent": p.parent,
        "parent_name": parent_name,
        "cmdline": cmd.map(|c| join_cmdline(&c)),
        "exe": p.exe,
        "user": p.user,
        "start_time_ms": p.start_time_ms,
        "status": p.status,
        "threads": threads,
        "handles": handles,
        "cpu": p.cpu,
        "mem": p.mem,
        "gpu": p.gpu,
        "disk_read_bytes_s": p.disk_read_bytes_s,
        "disk_write_bytes_s": p.disk_write_bytes_s,
        "priority": p.priority,
        "efficiency": p.efficiency,
        "description": meta.as_ref().and_then(|m| m.description.clone()),
        "version": meta.as_ref().and_then(|m| m.version.clone()),
    });
    if let Some(m) = meta.filter(|m| m.signed_known) {
        v["signer"] = json!(m.signer);
    }
    if let Some((rx, tx)) = crate::network::app_rates_for_pid(pid) {
        v["net_rx_bytes_s"] = json!(rx);
        v["net_tx_bytes_s"] = json!(tx);
    }
    Ok(v)
}

// ───────────────────────────── live topic ─────────────────────────────

/// One telemetry tick: record history / baselines and, when `publish`, return the payload of the
/// `processes` hub topic (the top `limit` processes by CPU).
pub fn tick(publish: bool, limit: usize) -> Option<Value> {
    let mut all = snapshot().ok()?;
    let now = ao_core::now_ms();
    procstats::record(now, &all);
    if !publish {
        return None;
    }
    let total = all.len();
    all.sort_by(|a, b| b.cpu.total_cmp(&a.cpu).then(b.mem.cmp(&a.mem)));
    all.truncate(limit);
    Some(json!({ "ts": now, "total": total, "processes": all }))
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

async fn details_get(Path(pid): Path<u32>) -> ApiResult<Json<Value>> {
    Ok(Json(details(pid).await?))
}

#[derive(Deserialize)]
struct HistQuery {
    window_ms: Option<i64>,
}

async fn history_get(Path(pid): Path<u32>, Query(q): Query<HistQuery>) -> ApiResult<Json<Value>> {
    let (interval_ms, points) = procstats::history(pid, q.window_ms.unwrap_or(60_000), ao_core::now_ms())
        .ok_or_else(|| ApiError::NotFound(format!("no history for process {pid}")))?;
    Ok(Json(json!({ "pid": pid, "interval_ms": interval_ms, "points": points })))
}

async fn baselines_get() -> ApiResult<Json<Value>> {
    // 30 one-minute samples before an app's "usual" is worth showing.
    Ok(Json(json!({ "window_days": procstats::BASELINE_DAYS, "baselines": procstats::baselines(30) })))
}

async fn suspend_post(State(ctx): State<Ctx>, Path(pid): Path<u32>) -> ApiResult<Json<Value>> {
    Ok(Json(set_suspended(&ctx, pid, true).await?))
}

async fn resume_post(State(ctx): State<Ctx>, Path(pid): Path<u32>) -> ApiResult<Json<Value>> {
    Ok(Json(set_suspended(&ctx, pid, false).await?))
}

async fn restart_post(State(ctx): State<Ctx>, Path(pid): Path<u32>) -> ApiResult<Json<Value>> {
    Ok(Json(restart(&ctx, pid).await?))
}

#[derive(Deserialize)]
struct EffBody {
    on: bool,
}

async fn efficiency_post(State(ctx): State<Ctx>, Path(pid): Path<u32>, Json(b): Json<EffBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_efficiency(&ctx, pid, b.on).await?))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/processes", get(list))
        .route("/processes/baselines", get(baselines_get))
        .route("/processes/kill-by-name", post(kill_name))
        .route("/processes/{pid}", get(details_get))
        .route("/processes/{pid}/history", get(history_get))
        .route("/processes/{pid}/kill", post(kill))
        .route("/processes/{pid}/suspend", post(suspend_post))
        .route("/processes/{pid}/resume", post(resume_post))
        .route("/processes/{pid}/restart", post(restart_post))
        .route("/processes/{pid}/efficiency", post(efficiency_post))
        .route("/processes/{pid}/priority", get(priority_get).post(priority_set))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("processes", with_sys(|_| ()).is_ok());
    ctx.set_cap("process_gpu", cfg!(windows));
    ctx.set_cap("process_suspend", cfg!(any(windows, unix)));
    ctx.set_cap("process_efficiency", cfg!(windows));
    procstats::load_baselines(ctx.paths().sub("system").join("process-baselines.json"));
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            warm_meta().await;
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
    let a = ctx.actions();
    a.register(spec("process.suspend", "Suspend (freeze) a process").args(json!({"pid": "number"})), |ctx, v| async move {
        #[derive(Deserialize)]
        struct A {
            pid: u32,
        }
        let a: A = args(v)?;
        set_suspended(&ctx, a.pid, true).await
    });
    a.register(spec("process.resume", "Resume a suspended process").args(json!({"pid": "number"})), |ctx, v| async move {
        #[derive(Deserialize)]
        struct A {
            pid: u32,
        }
        let a: A = args(v)?;
        set_suspended(&ctx, a.pid, false).await
    });
    a.register(
        spec("process.set_efficiency", "Turn Windows efficiency mode on/off for a process").args(json!({"pid": "number", "on": "bool"})),
        |ctx, v| async move {
            #[derive(Deserialize)]
            struct A {
                pid: u32,
                on: bool,
            }
            let a: A = args(v)?;
            set_efficiency(&ctx, a.pid, a.on).await
        },
    );
    a.register(spec("process.restart", "Restart an app (end all its processes and start it again)").args(json!({"pid": "number"})).danger(), |ctx, v| async move {
        #[derive(Deserialize)]
        struct A {
            pid: u32,
        }
        let a: A = args(v)?;
        restart(&ctx, a.pid).await
    });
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
            gpu: None,
            disk_read_bytes_s: None,
            disk_write_bytes_s: None,
            priority: None,
            description: None,
            efficiency: None,
        }
    }

    #[test]
    fn exe_meta_json() {
        let one = r#"{"path":"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe","description":"Google Chrome","product":"Google Chrome","version":"131.0.6778.86","status":"Valid","subject":"CN=Google LLC, O=Google LLC, L=Mountain View, S=California, C=US"}"#;
        let m = parse_exe_meta(one);
        let c = &m[r"c:\program files\google\chrome\application\chrome.exe"];
        assert_eq!(c.signer.as_deref(), Some("Google LLC"));
        assert_eq!(c.description.as_deref(), Some("Google Chrome"));
        assert!(c.signed_known);
        let arr = r#"[{"path":"C:\\x\\a.exe","description":"","product":"A Thing","version":null,"status":"NotSigned","subject":null},{"path":"C:\\y.exe","status":"Valid","subject":"CN=\"Glzr Software Pte. Ltd.\", O=x"}]"#;
        let m = parse_exe_meta(arr);
        assert_eq!(m[r"c:\x\a.exe"].description.as_deref(), Some("A Thing"));
        assert_eq!(m[r"c:\x\a.exe"].signer, None);
        assert!(m[r"c:\x\a.exe"].signed_known);
        assert_eq!(m[r"c:\y.exe"].signer.as_deref(), Some("Glzr Software Pte. Ltd."));
        assert!(parse_exe_meta("").is_empty());
    }

    #[test]
    fn proc_stat_and_cmdline() {
        let s = "1234 (my (weird) app) S 1 1234 1234 0 -1 4194560 100 0 0 0 5 3 0 0 20 10 7 0 12345 1000000 200 18446744073709551615";
        let x = parse_proc_stat(s).unwrap();
        assert_eq!(x.threads, Some(7));
        assert_eq!(x.priority, Some(Priority::BelowNormal));
        assert_eq!(join_cmdline(&["C:\\Program Files\\a.exe".into(), "--x".into()]), "\"C:\\Program Files\\a.exe\" --x");
        assert!(is_service_account(Some("SYSTEM")));
        assert!(!is_service_account(Some("tobin")));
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
