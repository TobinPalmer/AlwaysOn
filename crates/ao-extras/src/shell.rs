//! Remote shell (cap `shell`): run a PowerShell / cmd / WSL command on the PC, streaming output on
//! hub topic `shell.output` (`{job, line, stream}`) and job state on `shell`. Always requires
//! `confirm: true`.
use ao_core::actions::spec;
use ao_core::timeline::Level;
use ao_core::{cmd, now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::Json;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::process::Command;
use tokio::sync::watch;

const MAX_LINES: usize = 2000;
const KEEP_JOBS: usize = 30;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ShellConfig {
    pub enabled: bool,
    pub default_timeout_s: u64,
    pub max_timeout_s: u64,
}

impl Default for ShellConfig {
    fn default() -> Self {
        Self { enabled: true, default_timeout_s: 300, max_timeout_s: 3600 }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ShellKind {
    Powershell,
    Pwsh,
    Cmd,
    Wsl,
    Bash,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RunReq {
    #[serde(default = "default_shell")]
    pub shell: ShellKind,
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub timeout_s: Option<u64>,
    #[serde(default)]
    pub confirm: bool,
    /// Wait for completion and return the output instead of just the job id.
    #[serde(default)]
    pub wait: bool,
}

fn default_shell() -> ShellKind {
    if cfg!(windows) {
        ShellKind::Powershell
    } else {
        ShellKind::Bash
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Line {
    pub stream: &'static str,
    pub line: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Job {
    pub id: String,
    pub shell: ShellKind,
    pub command: String,
    pub cwd: Option<String>,
    /// running | success | failed | cancelled | timeout | error
    pub status: String,
    pub code: Option<i32>,
    pub started_ms: i64,
    pub ended_ms: Option<i64>,
    pub line_count: usize,
    #[serde(skip_serializing_if = "VecDeque::is_empty")]
    pub lines: VecDeque<Line>,
}

impl Job {
    fn summary(&self) -> Job {
        Job { lines: VecDeque::new(), ..self.clone() }
    }
    fn output(&self) -> String {
        self.lines.iter().map(|l| l.line.as_str()).collect::<Vec<_>>().join("\n")
    }
}

struct Entry {
    job: Arc<Mutex<Job>>,
    cancel: watch::Sender<bool>,
    done: watch::Receiver<bool>,
}

fn jobs() -> &'static Mutex<HashMap<String, Entry>> {
    static J: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    J.get_or_init(Default::default)
}

fn publish(ctx: &Ctx) {
    let mut list: Vec<Job> = jobs().lock().values().map(|e| e.job.lock().summary()).collect();
    list.sort_by_key(|j| -j.started_ms);
    let running = list.iter().filter(|j| j.status == "running").count();
    ctx.hub().publish("shell", json!({"jobs": list, "running": running}));
}

fn prune() {
    let mut j = jobs().lock();
    if j.len() <= KEEP_JOBS {
        return;
    }
    let mut done: Vec<(i64, String)> = j.iter().filter(|(_, e)| e.job.lock().status != "running").map(|(k, e)| (e.job.lock().started_ms, k.clone())).collect();
    done.sort();
    let excess = j.len() - KEEP_JOBS;
    for (_, k) in done.into_iter().take(excess) {
        j.remove(&k);
    }
}

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn build(ctx: &Ctx, r: &RunReq) -> ApiResult<Command> {
    let host_cwd = |c: &mut Command| -> ApiResult<()> {
        if let Some(d) = r.cwd.as_deref().filter(|d| !d.is_empty()) {
            if !std::path::Path::new(d).is_dir() {
                return Err(ApiError::bad(format!("cwd {d} is not a directory")));
            }
            c.current_dir(d);
        }
        Ok(())
    };
    let ps_args = |c: &mut Command| {
        let wrapped = format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; {}", r.command);
        c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &wrapped]);
    };
    let c = match r.shell {
        ShellKind::Powershell if cfg!(windows) => {
            let mut c = cmd::command("powershell.exe");
            ps_args(&mut c);
            host_cwd(&mut c)?;
            c
        }
        ShellKind::Powershell | ShellKind::Pwsh => {
            if !cmd::which("pwsh") {
                return Err(ApiError::unsupported("PowerShell (pwsh) is not installed"));
            }
            let mut c = cmd::command("pwsh");
            ps_args(&mut c);
            host_cwd(&mut c)?;
            c
        }
        ShellKind::Cmd => {
            #[cfg(windows)]
            {
                let mut c = cmd::command("cmd.exe");
                // pass the command line verbatim so cmd's own quoting rules apply
                c.raw_arg("/D /S /C \"").raw_arg(&r.command).raw_arg("\"");
                host_cwd(&mut c)?;
                c
            }
            #[cfg(not(windows))]
            {
                return Err(ApiError::unsupported("cmd is Windows-only"));
            }
        }
        ShellKind::Wsl | ShellKind::Bash => {
            if r.shell == ShellKind::Wsl && cfg!(windows) && !ctx.config().wsl.enabled {
                return Err(ApiError::unsupported("WSL is disabled in the config"));
            }
            let script = match r.cwd.as_deref().filter(|d| !d.is_empty()) {
                Some(d) => format!("cd {} && {}", sh_quote(d), r.command),
                None => r.command.clone(),
            };
            if cfg!(windows) && r.shell == ShellKind::Bash && !cmd::which("bash") {
                cmd::linux_command(ctx, "bash", &["-lc", &script], false)
            } else if r.shell == ShellKind::Wsl {
                cmd::linux_command(ctx, "bash", &["-lc", &script], false)
            } else {
                let mut c = cmd::command("bash");
                c.args(["-lc", &script]);
                c
            }
        }
    };
    let mut c = c;
    c.env("NO_COLOR", "1").env("TERM", "dumb");
    Ok(c)
}

/// Start a job; returns its id and a receiver that flips to true when done.
pub fn start_job(ctx: &Ctx, r: RunReq) -> ApiResult<(String, watch::Receiver<bool>)> {
    let cfg: ShellConfig = ctx.module_config("shell");
    if !cfg.enabled {
        return Err(ApiError::unsupported("the remote shell is disabled in the config"));
    }
    if !r.confirm {
        return Err(ApiError::bad("running shell commands is dangerous; pass confirm: true"));
    }
    if r.command.trim().is_empty() {
        return Err(ApiError::bad("command is required"));
    }
    let mut c = build(ctx, &r)?;
    let timeout = Duration::from_secs(r.timeout_s.unwrap_or(cfg.default_timeout_s).clamp(1, cfg.max_timeout_s.max(1)));
    let id = uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
    let job = Arc::new(Mutex::new(Job {
        id: id.clone(),
        shell: r.shell,
        command: r.command.clone(),
        cwd: r.cwd.clone(),
        status: "running".into(),
        code: None,
        started_ms: now_ms(),
        ended_ms: None,
        line_count: 0,
        lines: VecDeque::new(),
    }));
    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    let (done_tx, done_rx) = watch::channel(false);
    jobs().lock().insert(id.clone(), Entry { job: job.clone(), cancel: cancel_tx, done: done_rx.clone() });
    prune();
    let short: String = r.command.chars().take(120).collect();
    ctx.timeline().push("shell", Level::Info, format!("Shell ({}) command started", serde_json::to_value(r.shell).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default()), Some(short));
    publish(ctx);

    let ctx = ctx.clone();
    let jid = id.clone();
    tokio::spawn(async move {
        let j2 = job.clone();
        let hub = ctx.hub().clone();
        let jid2 = jid.clone();
        c.stdin(std::process::Stdio::null());
        let fut = cmd::stream_lines(c, move |line, err| {
            let stream = if err { "stderr" } else { "stdout" };
            hub.emit("shell.output", json!({"job": jid2, "line": line, "stream": stream}));
            let mut j = j2.lock();
            j.line_count += 1;
            if j.lines.len() >= MAX_LINES {
                j.lines.pop_front();
            }
            j.lines.push_back(Line { stream, line: line.to_string() });
        });
        let (status, code) = tokio::select! {
            r = tokio::time::timeout(timeout, fut) => match r {
                Ok(Ok(code)) => (if code == 0 { "success" } else { "failed" }, Some(code)),
                Ok(Err(e)) => {
                    job.lock().lines.push_back(Line { stream: "stderr", line: format!("failed to start: {e}") });
                    ("error", None)
                }
                Err(_) => ("timeout", None),
            },
            _ = cancel_rx.wait_for(|c| *c) => ("cancelled", None),
        };
        {
            let mut j = job.lock();
            j.status = status.into();
            j.code = code;
            j.ended_ms = Some(now_ms());
        }
        if status != "success" {
            let what = match status {
                "failed" => format!("exit code {}", code.unwrap_or(-1)),
                s => s.to_string(),
            };
            ctx.timeline().push("shell", Level::Warning, format!("Shell command {what}"), Some(job.lock().command.chars().take(120).collect()));
        }
        hub_done(&ctx, &jid, status, code);
        let _ = done_tx.send(true);
        publish(&ctx);
    });
    Ok((id, done_rx))
}

fn hub_done(ctx: &Ctx, id: &str, status: &str, code: Option<i32>) {
    ctx.hub().emit("shell.output", json!({"job": id, "done": true, "status": status, "code": code}));
}

async fn wait_result(id: &str, mut done: watch::Receiver<bool>) -> ApiResult<Value> {
    let _ = done.wait_for(|d| *d).await;
    let j = jobs().lock().get(id).map(|e| e.job.lock().clone()).ok_or_else(|| ApiError::NotFound(format!("job {id}")))?;
    Ok(json!({"job": j.id, "status": j.status, "code": j.code, "output": j.output(), "truncated": j.line_count > j.lines.len()}))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/shell/run", post(h_run))
        .route("/shell/jobs", get(h_jobs))
        .route("/shell/jobs/{id}", get(h_job))
        .route("/shell/jobs/{id}/cancel", post(h_cancel))
}

async fn h_run(State(ctx): State<Ctx>, Json(r): Json<RunReq>) -> ApiResult<Json<Value>> {
    let wait = r.wait;
    let (id, done) = start_job(&ctx, r)?;
    if wait {
        return Ok(Json(wait_result(&id, done).await?));
    }
    Ok(Json(json!({"job": id})))
}

async fn h_jobs(State(_ctx): State<Ctx>) -> Json<Value> {
    let mut list: Vec<Job> = jobs().lock().values().map(|e| e.job.lock().summary()).collect();
    list.sort_by_key(|j| -j.started_ms);
    Json(json!({"jobs": list}))
}

async fn h_job(State(_ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Job>> {
    jobs().lock().get(&id).map(|e| Json(e.job.lock().clone())).ok_or_else(|| ApiError::NotFound(format!("job {id}")))
}

async fn h_cancel(State(_ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let j = jobs().lock();
    let e = j.get(&id).ok_or_else(|| ApiError::NotFound(format!("job {id}")))?;
    if *e.done.borrow() {
        return Err(ApiError::Conflict("job already finished".into()));
    }
    let _ = e.cancel.send(true);
    Ok(Json(json!({"ok": true})))
}

pub fn start(ctx: &Ctx) {
    let c: ShellConfig = ctx.module_config("shell");
    ctx.set_cap("shell", c.enabled);
    if !c.enabled {
        return;
    }
    ctx.actions().register(
        spec("shell.run", "Run a shell command on the computer and return its output")
            .args(json!({"shell": "powershell|pwsh|cmd|wsl|bash", "command": "string", "cwd": "string (optional)", "timeout_s": "number (optional, default 300)"}))
            .danger(),
        |ctx, a: Value| async move {
            let mut a = a;
            a["confirm"] = json!(true); // the action itself is marked dangerous; callers confirm upstream
            let r: RunReq = serde_json::from_value(a).map_err(|e| ApiError::bad(format!("invalid args: {e}")))?;
            let (id, done) = start_job(&ctx, r)?;
            wait_result(&id, done).await
        },
    );
}
