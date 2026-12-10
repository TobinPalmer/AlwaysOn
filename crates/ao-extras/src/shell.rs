//! Remote shell (cap `shell`): run a PowerShell / cmd / WSL command on the PC, streaming output on
//! hub topic `shell.output` (`{job, line, stream}`) and job state on `shell`. Always requires
//! `confirm: true`.
//!
//! Interactive jobs (everything started without `wait`) keep a piped stdin open so the phone can
//! answer prompts (`POST /shell/jobs/{id}/stdin`). There is no pseudo-terminal: programs that read
//! from the console device directly (sudo's password prompt, `Read-Host -AsSecureString` on some
//! hosts) can't be answered this way. Output that stops without a newline is flushed as a partial
//! line after a short pause so prompts show up; such a job reports `waiting: true`.
//!
//! Sessions ("tabs") persist a working directory and environment variables across commands:
//! `cd` / `Set-Location` / `export` / `$env:X=` / `set X=` typed into a session update its state
//! (each command still runs in a fresh shell process).
use ao_core::actions::spec;
use ao_core::timeline::Level;
use ao_core::{cmd, now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::Json;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::process::Stdio;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::{ChildStdin, Command};
use tokio::sync::watch;

const MAX_LINES: usize = 2000;
const KEEP_JOBS: usize = 30;
const MAX_SESSIONS: usize = 20;
/// Pause after which a line without a trailing newline is flushed (and treated as a prompt).
const FLUSH: Duration = Duration::from_millis(250);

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

impl ShellKind {
    fn parse(s: &str) -> Option<Self> {
        serde_json::from_value(json!(s.trim().to_ascii_lowercase())).ok()
    }
    fn as_str(self) -> &'static str {
        match self {
            Self::Powershell => "powershell",
            Self::Pwsh => "pwsh",
            Self::Cmd => "cmd",
            Self::Wsl => "wsl",
            Self::Bash => "bash",
        }
    }
    /// Runs inside Linux (bash syntax, POSIX paths).
    fn linux(self) -> bool {
        matches!(self, Self::Wsl | Self::Bash)
    }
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
    /// Wait for completion and return the output instead of just the job id. Waited jobs get no
    /// stdin (EOF), so a prompt can't hang them.
    #[serde(default)]
    pub wait: bool,
    #[serde(skip)]
    session: Option<String>,
    #[serde(skip)]
    env: BTreeMap<String, String>,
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
    /// stdout | stderr | stdin (echo of non-secret input)
    pub stream: &'static str,
    pub line: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Job {
    pub id: String,
    pub shell: ShellKind,
    pub command: String,
    pub cwd: Option<String>,
    /// Session (tab) the job ran in, if any.
    pub session: Option<String>,
    /// running | success | failed | cancelled | timeout | error
    pub status: String,
    pub code: Option<i32>,
    pub started_ms: i64,
    pub ended_ms: Option<i64>,
    pub line_count: usize,
    /// First non-empty output line (ANSI-stripped).
    pub preview: Option<String>,
    /// Last non-empty output line (ANSI-stripped).
    pub tail: Option<String>,
    /// Best guess that the command is blocked on input (see [`looks_waiting`]).
    pub waiting: bool,
    /// stdin is open and accepts `POST /shell/jobs/{id}/stdin`.
    pub interactive: bool,
    #[serde(skip_serializing_if = "VecDeque::is_empty")]
    pub lines: VecDeque<Line>,
    #[serde(skip)]
    partial: bool,
    #[serde(skip)]
    last_out_ms: i64,
}

impl Job {
    fn new(id: String, r: &RunReq, interactive: bool) -> Self {
        let now = now_ms();
        Job {
            id,
            shell: r.shell,
            command: r.command.clone(),
            cwd: r.cwd.clone(),
            session: r.session.clone(),
            status: "running".into(),
            code: None,
            started_ms: now,
            ended_ms: None,
            line_count: 0,
            preview: None,
            tail: None,
            waiting: false,
            interactive,
            lines: VecDeque::new(),
            partial: false,
            last_out_ms: now,
        }
    }
    fn snapshot(&self, with_lines: bool) -> Job {
        let running = self.status == "running";
        let waiting = looks_waiting(self.interactive && running, self.partial, self.tail.as_deref(), now_ms() - self.last_out_ms);
        Job {
            lines: if with_lines { self.lines.clone() } else { VecDeque::new() },
            waiting,
            interactive: self.interactive && running,
            ..self.clone()
        }
    }
    fn output(&self) -> String {
        self.lines.iter().filter(|l| l.stream != "stdin").map(|l| l.line.as_str()).collect::<Vec<_>>().join("\n")
    }
    fn push(&mut self, stream: &'static str, line: &str) {
        self.line_count += 1;
        if self.lines.len() >= MAX_LINES {
            self.lines.pop_front();
        }
        self.lines.push_back(Line { stream, line: line.to_string() });
        if stream != "stdin" {
            let plain = strip_ansi(line);
            let plain = plain.trim();
            if !plain.is_empty() {
                if self.preview.is_none() {
                    self.preview = Some(trunc(plain, 200));
                }
                self.tail = Some(trunc(plain, 200));
            }
        }
    }
}

fn trunc(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Remove ANSI escape sequences (CSI `ESC [ … letter`, OSC `ESC ] … BEL|ESC \`, and 2-byte escapes).
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        match it.next() {
            Some('[') => {
                for c in it.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            Some(']') => {
                while let Some(c) = it.next() {
                    if c == '\x07' {
                        break;
                    }
                    if c == '\x1b' {
                        if it.peek() == Some(&'\\') {
                            it.next();
                        }
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Does this (last) output line look like a question waiting for an answer?
pub fn prompt_like(line: &str) -> bool {
    let t = line.trim_end();
    let l = t.to_ascii_lowercase();
    if ["[y/n]", "(y/n)", "[y/n/a]", "(yes/no)", "[yes/no]", "password", "passphrase", "press enter", "press any key"].iter().any(|p| l.contains(p)) {
        return true;
    }
    matches!(t.chars().last(), Some(':' | '?' | '>' | ']' | ')'))
}

/// Prompts whose answer must never be echoed or kept, even if the client forgot `secret: true`.
pub fn looks_secret(prompt: &str) -> bool {
    let l = prompt.to_ascii_lowercase();
    ["password", "passphrase", "passwort", " pin", "pin:", "secret", "token"].iter().any(|p| l.contains(p))
}

/// Heuristic for `waiting`: we have no terminal, so "blocked on stdin" is guessed from the output:
/// the program printed something without a newline and went quiet (a prompt), or its last line
/// looks like a question and nothing happened for a while.
pub fn looks_waiting(open: bool, partial: bool, tail: Option<&str>, quiet_ms: i64) -> bool {
    open && ((partial && quiet_ms >= FLUSH.as_millis() as i64) || (quiet_ms >= 1500 && tail.is_some_and(prompt_like)))
}

struct Entry {
    job: Arc<Mutex<Job>>,
    cancel: watch::Sender<bool>,
    done: watch::Receiver<bool>,
    stdin: Arc<tokio::sync::Mutex<Option<ChildStdin>>>,
}

fn jobs() -> &'static Mutex<HashMap<String, Entry>> {
    static J: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    J.get_or_init(Default::default)
}

fn job_list() -> Vec<Job> {
    let mut list: Vec<Job> = jobs().lock().values().map(|e| e.job.lock().snapshot(false)).collect();
    list.sort_by_key(|j| -j.started_ms);
    list
}

fn publish(ctx: &Ctx) {
    let list = job_list();
    let running = list.iter().filter(|j| j.status == "running").count();
    let sessions = sessions_snapshot(ctx);
    ctx.hub().publish("shell", json!({"jobs": list, "running": running, "sessions": sessions}));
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

/// `cd` target for bash: keeps a leading `~` unquoted so it still expands.
fn bash_dir(d: &str) -> String {
    if d == "~" {
        "~".into()
    } else if let Some(rest) = d.strip_prefix("~/") {
        format!("~/{}", sh_quote(rest))
    } else {
        sh_quote(d)
    }
}

fn build(ctx: &Ctx, r: &RunReq, interactive: bool) -> ApiResult<Command> {
    let host_cwd = |c: &mut Command| -> ApiResult<()> {
        if let Some(d) = r.cwd.as_deref().filter(|d| !d.is_empty()) {
            if !std::path::Path::new(d).is_dir() {
                return Err(ApiError::bad(format!("cwd {d} is not a directory")));
            }
            c.current_dir(d);
        }
        for (k, v) in &r.env {
            c.env(k, v);
        }
        Ok(())
    };
    let ps_args = |c: &mut Command| {
        // Interactive jobs drop -NonInteractive so Read-Host can read the piped stdin.
        let input = if interactive { "try { [Console]::InputEncoding=[Text.Encoding]::UTF8 } catch {}; " } else { "" };
        let wrapped = format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; {input}$ProgressPreference='SilentlyContinue'; {}", r.command);
        c.arg("-NoProfile");
        if !interactive {
            c.arg("-NonInteractive");
        }
        c.args(["-ExecutionPolicy", "Bypass", "-Command", &wrapped]);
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
            let mut script = String::new();
            for (k, v) in &r.env {
                script.push_str(&format!("export {k}={}; ", sh_quote(v)));
            }
            if let Some(d) = r.cwd.as_deref().filter(|d| !d.is_empty()) {
                script.push_str(&format!("cd {} && ", bash_dir(d)));
            }
            script.push_str(&r.command);
            if (cfg!(windows) && r.shell == ShellKind::Bash && !cmd::which("bash")) || r.shell == ShellKind::Wsl {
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

/// Same heuristic as `ao_core::cmd`: wsl.exe and a few Windows tools emit UTF-16LE.
fn decode(bytes: &[u8]) -> String {
    if bytes.len() >= 4 && bytes.iter().skip(1).step_by(2).take(64).filter(|b| **b == 0).count() > 8 {
        let u16s: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes(*c)).collect();
        return String::from_utf16_lossy(&u16s).trim_start_matches('\u{feff}').to_string();
    }
    String::from_utf8_lossy(bytes).trim_start_matches('\u{feff}').to_string()
}

fn emit_text(text: &str, err: bool, partial: bool, sink: &(dyn Fn(&str, bool, bool) + Sync)) {
    for part in text.split('\r') {
        let t = part.trim_end();
        if !t.is_empty() {
            sink(t, err, partial);
        }
    }
}

/// Read a pipe, emitting complete lines, and flushing an unterminated line after [`FLUSH`] of
/// silence (that's how prompts become visible).
async fn pump<R: AsyncRead + Unpin>(mut r: R, err: bool, sink: &(dyn Fn(&str, bool, bool) + Sync)) -> std::io::Result<()> {
    let mut pending: Vec<u8> = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        let n = if pending.is_empty() {
            r.read(&mut buf).await?
        } else {
            // `read` is cancel-safe, so a timeout loses nothing.
            match tokio::time::timeout(FLUSH, r.read(&mut buf)).await {
                Ok(n) => n?,
                Err(_) => {
                    emit_text(&decode(&pending), err, true, sink);
                    pending.clear();
                    continue;
                }
            }
        };
        if n == 0 {
            if !pending.is_empty() {
                emit_text(&decode(&pending), err, false, sink);
            }
            return Ok(());
        }
        pending.extend_from_slice(&buf[..n]);
        while let Some(i) = pending.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = pending.drain(..=i).collect();
            emit_text(&decode(&line), err, false, sink);
        }
    }
}

fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_string()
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
    let interactive = !r.wait;
    let mut c = build(ctx, &r, interactive)?;
    c.stdin(if interactive { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c.spawn().map_err(|e| ApiError::internal(format!("failed to start {}: {e}", r.shell.as_str())))?;
    let (Some(out), Some(err)) = (child.stdout.take(), child.stderr.take()) else {
        return Err(ApiError::internal("failed to capture the command's output"));
    };
    let stdin = Arc::new(tokio::sync::Mutex::new(child.stdin.take()));
    let timeout = Duration::from_secs(r.timeout_s.unwrap_or(cfg.default_timeout_s).clamp(1, cfg.max_timeout_s.max(1)));
    let id = new_id();
    let job = Arc::new(Mutex::new(Job::new(id.clone(), &r, interactive)));
    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    let (done_tx, done_rx) = watch::channel(false);
    jobs().lock().insert(id.clone(), Entry { job: job.clone(), cancel: cancel_tx, done: done_rx.clone(), stdin: stdin.clone() });
    prune();
    let short: String = r.command.chars().take(120).collect();
    ctx.timeline().push("shell", Level::Info, format!("Shell ({}) command started", r.shell.as_str()), Some(short));
    publish(ctx);

    let ctx = ctx.clone();
    let jid = id.clone();
    tokio::spawn(async move {
        let sink_job = job.clone();
        let sink_ctx = ctx.clone();
        let sink_id = jid.clone();
        let sink = move |line: &str, err: bool, partial: bool| {
            let stream = if err { "stderr" } else { "stdout" };
            sink_ctx.hub().emit("shell.output", json!({"job": sink_id, "line": line, "stream": stream, "partial": partial}));
            {
                let mut j = sink_job.lock();
                j.push(stream, line);
                j.partial = partial;
                j.last_out_ms = now_ms();
            }
            if partial {
                publish(&sink_ctx); // `waiting` just flipped on
            }
        };
        // Owns the child, so dropping the future kills it (kill_on_drop).
        let mut fut = Box::pin(async move {
            tokio::try_join!(pump(out, false, &sink), pump(err, true, &sink))?;
            Ok::<i32, std::io::Error>(child.wait().await?.code().unwrap_or(-1))
        });
        let deadline = tokio::time::sleep(timeout);
        tokio::pin!(deadline);
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        let mut last_waiting = false;
        let (status, code) = loop {
            tokio::select! {
                r = &mut fut => break match r {
                    Ok(code) => (if code == 0 { "success" } else { "failed" }, Some(code)),
                    Err(e) => {
                        job.lock().push("stderr", &format!("output error: {e}"));
                        ("error", None)
                    }
                },
                _ = &mut deadline => break ("timeout", None),
                _ = cancel_rx.wait_for(|c| *c) => break ("cancelled", None),
                _ = tick.tick() => {
                    // The prompt-like-tail heuristic changes with time alone; republish on flips.
                    let w = job.lock().snapshot(false).waiting;
                    if w != last_waiting {
                        last_waiting = w;
                        publish(&ctx);
                    }
                }
            }
        };
        drop(fut); // kills the child if it's still running
        stdin.lock().await.take();
        {
            let mut j = job.lock();
            j.status = status.into();
            j.code = code;
            j.ended_ms = Some(now_ms());
            j.partial = false;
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

/// Record a job that completed without spawning anything (e.g. `cd` in a session).
fn finished_job(ctx: &Ctx, r: &RunReq, ok: bool, lines: &[(&'static str, String)]) -> String {
    let id = new_id();
    let mut job = Job::new(id.clone(), r, false);
    for (s, l) in lines {
        job.push(s, l);
    }
    job.status = if ok { "success" } else { "failed" }.into();
    job.code = Some(if ok { 0 } else { 1 });
    job.ended_ms = Some(now_ms());
    let (cancel, _) = watch::channel(false);
    let (_done_tx, done) = watch::channel(true);
    jobs().lock().insert(id.clone(), Entry { job: Arc::new(Mutex::new(job)), cancel, done, stdin: Default::default() });
    prune();
    hub_done(ctx, &id, if ok { "success" } else { "failed" }, Some(if ok { 0 } else { 1 }));
    id
}

fn hub_done(ctx: &Ctx, id: &str, status: &str, code: Option<i32>) {
    ctx.hub().emit("shell.output", json!({"job": id, "done": true, "status": status, "code": code}));
}

async fn wait_result(id: &str, mut done: watch::Receiver<bool>) -> ApiResult<Value> {
    let _ = done.wait_for(|d| *d).await;
    let j = jobs().lock().get(id).map(|e| e.job.lock().clone()).ok_or_else(|| ApiError::NotFound(format!("job {id}")))?;
    Ok(json!({"job": j.id, "status": j.status, "code": j.code, "output": j.output(), "truncated": j.line_count > j.lines.len()}))
}

// ------------------------------------------------------------------ sessions

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    pub id: String,
    pub name: String,
    pub shell: ShellKind,
    /// Working directory; `None` = the shell's default. WSL sessions may hold `~`.
    pub cwd: Option<String>,
    /// Variables set with `export` / `$env:X =` / `set X=` (applied to every command in the tab).
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    pub created_ms: i64,
    pub last_used_ms: Option<i64>,
}

fn session_store() -> &'static Mutex<Option<Vec<Session>>> {
    static S: OnceLock<Mutex<Option<Vec<Session>>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn sessions_file(ctx: &Ctx) -> std::path::PathBuf {
    ctx.paths().sub("extras").join("shell_sessions.json")
}

/// Run `f` on the (lazily loaded) session list; persists when `f` returns `save = true`.
fn with_sessions<T>(ctx: &Ctx, f: impl FnOnce(&mut Vec<Session>) -> (T, bool)) -> T {
    let mut g = session_store().lock();
    let list = g.get_or_insert_with(|| std::fs::read(sessions_file(ctx)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default());
    let (out, save) = f(list);
    if save {
        let file = sessions_file(ctx);
        if let Some(dir) = file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(b) = serde_json::to_vec_pretty(&*list) {
            if let Err(e) = std::fs::write(&file, b) {
                tracing::warn!("saving shell sessions: {e}");
            }
        }
    }
    out
}

fn sessions_snapshot(ctx: &Ctx) -> Vec<Session> {
    with_sessions(ctx, |l| (l.clone(), false))
}

fn shell_label(ctx: &Ctx, shell: ShellKind) -> String {
    match shell {
        ShellKind::Powershell => "PowerShell".into(),
        ShellKind::Pwsh => "PowerShell 7".into(),
        ShellKind::Cmd => "Command Prompt".into(),
        ShellKind::Wsl if cfg!(windows) => ctx.config().wsl.distro.clone(),
        ShellKind::Wsl => "Linux".into(),
        ShellKind::Bash => "Bash".into(),
    }
}

/// "PowerShell", "PowerShell 2", … — first free name.
pub fn unique_name(base: &str, taken: &[&str]) -> String {
    let mut name = base.to_string();
    let mut n = 2;
    while taken.contains(&name.as_str()) {
        name = format!("{base} {n}");
        n += 1;
    }
    name
}

fn home() -> String {
    dirs::home_dir().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()
}

fn check_cwd(shell: ShellKind, cwd: &str) -> ApiResult<()> {
    if !shell.linux() && !std::path::Path::new(cwd).is_dir() {
        return Err(ApiError::bad(format!("{cwd} is not a folder on this computer")));
    }
    Ok(())
}

fn session_not_found() -> ApiError {
    ApiError::NotFound("That session was closed".into())
}

#[derive(Deserialize)]
struct NewSession {
    #[serde(default)]
    shell: Option<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

async fn h_sessions(State(ctx): State<Ctx>) -> Json<Value> {
    Json(json!({"sessions": sessions_snapshot(&ctx)}))
}

async fn h_new_session(State(ctx): State<Ctx>, Json(b): Json<NewSession>) -> ApiResult<Json<Session>> {
    let shell = match b.shell.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(s) => ShellKind::parse(s).ok_or_else(|| ApiError::bad("Unknown shell"))?,
        None => default_shell(),
    };
    let cwd = match b.cwd.map(|c| c.trim().to_string()).filter(|c| !c.is_empty()) {
        Some(c) => {
            check_cwd(shell, &c)?;
            Some(c)
        }
        None if shell.linux() && cfg!(windows) => Some("~".into()),
        None => Some(home()).filter(|h| !h.is_empty()),
    };
    let base = b.name.map(|n| trunc(n.trim(), 32)).filter(|n| !n.is_empty()).unwrap_or_else(|| shell_label(&ctx, shell));
    let s = with_sessions(&ctx, |list| {
        if list.len() >= MAX_SESSIONS {
            return (Err(ApiError::Conflict(format!("Close a tab first (at most {MAX_SESSIONS})"))), false);
        }
        let taken: Vec<&str> = list.iter().map(|s| s.name.as_str()).collect();
        let s = Session { id: format!("s{}", &new_id()[..8]), name: unique_name(&base, &taken), shell, cwd, env: BTreeMap::new(), created_ms: now_ms(), last_used_ms: None };
        list.push(s.clone());
        (Ok(s), true)
    })?;
    publish(&ctx);
    Ok(Json(s))
}

#[derive(Deserialize)]
struct EditSession {
    #[serde(default)]
    name: Option<String>,
    /// Present-but-empty clears it (shell default).
    #[serde(default, deserialize_with = "some_value")]
    cwd: Option<Option<String>>,
    #[serde(default)]
    env: Option<BTreeMap<String, String>>,
}

fn some_value<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Ok(Some(Option::<String>::deserialize(d)?))
}

async fn h_edit_session(State(ctx): State<Ctx>, Path(id): Path<String>, Json(b): Json<EditSession>) -> ApiResult<Json<Session>> {
    if let Some(env) = &b.env {
        if let Some(k) = env.keys().find(|k| !valid_env_name(k)) {
            return Err(ApiError::bad(format!("{k} is not a valid variable name")));
        }
    }
    let s = with_sessions(&ctx, |list| {
        let Some(s) = list.iter_mut().find(|s| s.id == id) else {
            return (Err(session_not_found()), false);
        };
        if let Some(cwd) = &b.cwd {
            let cwd = cwd.as_deref().map(str::trim).filter(|c| !c.is_empty());
            if let Some(c) = cwd {
                if let Err(e) = check_cwd(s.shell, c) {
                    return (Err(e), false);
                }
            }
            s.cwd = cwd.map(String::from);
        }
        if let Some(n) = b.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
            s.name = trunc(n, 32);
        }
        if let Some(env) = &b.env {
            s.env = env.clone();
        }
        (Ok(s.clone()), true)
    })?;
    publish(&ctx);
    Ok(Json(s))
}

async fn h_close_session(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let busy = jobs().lock().values().any(|e| {
        let j = e.job.lock();
        j.session.as_deref() == Some(id.as_str()) && j.status == "running"
    });
    with_sessions(&ctx, |list| {
        let Some(i) = list.iter().position(|s| s.id == id) else {
            return (Err(session_not_found()), false);
        };
        if busy {
            return (Err(ApiError::Conflict("A command is still running in this tab".into())), false);
        }
        list.remove(i);
        (Ok(()), true)
    })?;
    publish(&ctx);
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
struct SessionRun {
    #[serde(default)]
    command: String,
    #[serde(default)]
    confirm: bool,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    timeout_s: Option<u64>,
}

fn valid_env_name(k: &str) -> bool {
    let mut c = k.chars();
    c.next().is_some_and(|f| f.is_ascii_alphabetic() || f == '_') && c.all(|x| x.is_ascii_alphanumeric() || x == '_') && k.len() <= 128
}

/// A single statement (no chaining / pipes / redirection) – the only kind we track.
fn single_statement(cmd: &str) -> bool {
    !cmd.contains(['\n', ';', '|', '&', '<', '>', '`'])
}

fn unquote(s: &str) -> &str {
    let s = s.trim();
    for q in ['"', '\''] {
        if s.len() >= 2 && s.starts_with(q) && s.ends_with(q) {
            return &s[1..s.len() - 1];
        }
    }
    s
}

/// `cd x` / `chdir x` / `Set-Location x` / `sl x` / `pushd x` (also cmd's `cd..` and `cd /d x`).
/// Returns the (unquoted, possibly empty) target, or `None` if this isn't a plain directory change.
pub fn parse_cd(shell: ShellKind, command: &str) -> Option<String> {
    let c = command.trim();
    if !single_statement(c) {
        return None;
    }
    let lower = c.to_ascii_lowercase();
    if shell == ShellKind::Cmd && (lower == "cd.." || lower == "cd\\") {
        return Some(c[2..].to_string());
    }
    let (word, rest) = c.split_once(char::is_whitespace).unwrap_or((c, ""));
    let word = word.to_ascii_lowercase();
    let known = match shell {
        ShellKind::Powershell | ShellKind::Pwsh => ["cd", "chdir", "set-location", "sl", "pushd"].contains(&word.as_str()),
        ShellKind::Cmd => ["cd", "chdir", "pushd"].contains(&word.as_str()),
        ShellKind::Wsl | ShellKind::Bash => ["cd", "pushd"].contains(&word.as_str()),
    };
    if !known {
        return None;
    }
    let mut rest = rest.trim();
    loop {
        let (flag, tail) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
        let f = flag.to_ascii_lowercase();
        let is_flag = match shell {
            ShellKind::Cmd => f == "/d",
            ShellKind::Powershell | ShellKind::Pwsh => f == "-path" || f == "-literalpath",
            _ => false,
        };
        if !is_flag {
            break;
        }
        rest = tail.trim();
    }
    if shell.linux() && (rest.starts_with('-') || rest.contains('$')) {
        return None; // `cd -`, `cd $VAR`: let bash work it out (handled by the pwd probe)
    }
    Some(unquote(rest).to_string())
}

/// Lexically resolve a `cd` target against `cwd` (Windows paths when `windows`, POSIX otherwise).
/// Expands `~`, `$HOME`, `$env:USERPROFILE`, `%USERPROFILE%`. `None` = can't tell (e.g. `cd -`).
pub fn resolve_dir(windows: bool, home: &str, cwd: Option<&str>, arg: &str) -> Option<String> {
    let a = unquote(arg);
    if a.is_empty() || a == "~" {
        return Some(home.to_string());
    }
    if a == "-" || a.starts_with('+') {
        return None;
    }
    let mut a = a.to_string();
    for var in ["$HOME", "$env:USERPROFILE", "$env:HOME", "%USERPROFILE%", "%HOMEPATH%"] {
        if a.len() >= var.len() && a[..var.len()].eq_ignore_ascii_case(var) {
            a = format!("{home}{}", &a[var.len()..]);
        }
    }
    if let Some(rest) = a.strip_prefix('~') {
        if rest.is_empty() || rest.starts_with(['/', '\\']) {
            a = format!("{home}{rest}");
        }
    }
    if a.contains(['$', '%', '*', '?']) {
        return None;
    }
    let split = |s: &str| -> Vec<String> { s.split(['/', '\\']).filter(|p| !p.is_empty()).map(String::from).collect() };
    let (root, base): (String, Vec<String>) = if windows {
        let drive_of = |s: &str| -> Option<String> {
            let b = s.as_bytes();
            (b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic()).then(|| s[..2].to_ascii_uppercase())
        };
        if a.starts_with("\\\\") || a.starts_with("//") {
            let parts = split(&a);
            if parts.len() < 2 {
                return None;
            }
            let root = format!("\\\\{}\\{}", parts[0], parts[1]);
            let v = normalize(Vec::new(), &parts[2..]);
            return Some(if v.is_empty() { root } else { format!("{root}\\{}", v.join("\\")) });
        } else if let Some(d) = drive_of(&a) {
            // `D:foo` is relative to D:'s own cwd, which we don't track: treat it as D:\foo
            (d, Vec::new())
        } else {
            let cur = cwd.unwrap_or(home);
            let d = drive_of(cur)?;
            if a.starts_with(['/', '\\']) {
                (d, Vec::new())
            } else {
                (d, split(&cur[2..]))
            }
        }
    } else if a.starts_with('/') {
        (String::new(), Vec::new())
    } else {
        (String::new(), split(cwd.unwrap_or(home)))
    };
    let rel = if windows && a.len() >= 2 && a.as_bytes()[1] == b':' { a[2..].to_string() } else { a.clone() };
    let parts = normalize(base, &split(&rel));
    Some(if windows { format!("{root}\\{}", parts.join("\\")) } else { format!("/{}", parts.join("/")) })
}

fn normalize(mut parts: Vec<String>, segs: &[String]) -> Vec<String> {
    for seg in segs {
        match seg.as_str() {
            "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(seg.clone()),
        }
    }
    parts
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnvChange {
    Set(String, String),
    Unset(String),
}

/// A value we can store verbatim: quoted literal, or a bare word without expansions.
fn literal_value(v: &str, ps: bool) -> Option<String> {
    let v = v.trim();
    if v.len() >= 2 && v.starts_with('\'') && v.ends_with('\'') {
        let inner = &v[1..v.len() - 1];
        return Some(if ps { inner.replace("''", "'") } else if inner.contains('\'') { return None } else { inner.to_string() });
    }
    if v.len() >= 2 && v.starts_with('"') && v.ends_with('"') {
        let inner = &v[1..v.len() - 1];
        return (!inner.contains(['$', '`', '\\', '"'])).then(|| inner.to_string());
    }
    if ps {
        return None; // PowerShell needs quotes around strings
    }
    (!v.contains(['$', '`', '\\', '"', '\'', ' ', '\t', '*', '?', '~'])).then(|| v.to_string())
}

/// `export K=V` / `unset K` (bash), `$env:K = 'V'` / `Remove-Item Env:K` (PowerShell),
/// `set K=V` / `set K=` (cmd). `None` = not a plain variable assignment.
pub fn parse_env(shell: ShellKind, command: &str) -> Option<EnvChange> {
    let c = command.trim();
    if !single_statement(c) {
        return None;
    }
    let (word, rest) = c.split_once(char::is_whitespace).map(|(w, r)| (w, r.trim())).unwrap_or((c, ""));
    let word_l = word.to_ascii_lowercase();
    let ok = |k: &str| valid_env_name(k).then(|| k.to_string());
    match shell {
        ShellKind::Wsl | ShellKind::Bash => match word_l.as_str() {
            "export" => {
                let (k, v) = rest.split_once('=')?;
                Some(EnvChange::Set(ok(k)?, literal_value(v, false)?))
            }
            "unset" => Some(EnvChange::Unset(ok(rest)?)),
            _ => None,
        },
        ShellKind::Powershell | ShellKind::Pwsh => {
            if c.len() > 5 && c[..5].eq_ignore_ascii_case("$env:") {
                let (k, v) = c[5..].split_once('=')?;
                return Some(EnvChange::Set(ok(k.trim())?, literal_value(v, true)?));
            }
            if word_l == "remove-item" {
                let p = rest.strip_prefix("-Path ").unwrap_or(rest).trim();
                if p.len() > 4 && p[..4].eq_ignore_ascii_case("env:") {
                    return Some(EnvChange::Unset(ok(p[4..].trim_start_matches('\\'))?));
                }
            }
            None
        }
        ShellKind::Cmd => {
            if word_l != "set" || rest.starts_with('/') {
                return None;
            }
            let body = unquote(rest);
            let (k, v) = body.split_once('=')?;
            if v.contains('%') {
                return None;
            }
            let k = ok(k)?;
            Some(if v.is_empty() { EnvChange::Unset(k) } else { EnvChange::Set(k, v.to_string()) })
        }
    }
}

#[derive(Serialize)]
struct RunResp {
    job: String,
    cwd: Option<String>,
}

fn session_cwd(ctx: &Ctx, id: &str) -> Option<String> {
    with_sessions(ctx, |l| (l.iter().find(|s| s.id == id).and_then(|s| s.cwd.clone()), false))
}

fn set_session<F: FnOnce(&mut Session)>(ctx: &Ctx, id: &str, f: F) {
    with_sessions(ctx, |l| match l.iter_mut().find(|s| s.id == id) {
        Some(s) => {
            f(s);
            ((), true)
        }
        None => ((), false),
    })
}

async fn h_session_run(State(ctx): State<Ctx>, Path(id): Path<String>, Json(b): Json<SessionRun>) -> ApiResult<Json<RunResp>> {
    let cfg: ShellConfig = ctx.module_config("shell");
    if !cfg.enabled {
        return Err(ApiError::unsupported("the remote shell is disabled in the config"));
    }
    if !b.confirm {
        return Err(ApiError::bad("confirm: true is required"));
    }
    let command = b.command.trim().to_string();
    if command.is_empty() {
        return Err(ApiError::bad("Type a command first"));
    }
    let sess = with_sessions(&ctx, |l| match l.iter_mut().find(|s| s.id == id) {
        Some(s) => {
            s.last_used_ms = Some(now_ms());
            (Some(s.clone()), true)
        }
        None => (None, false),
    })
    .ok_or_else(session_not_found)?;
    let cwd = b.cwd.map(|c| c.trim().to_string()).filter(|c| !c.is_empty()).or(sess.cwd.clone());
    let req = RunReq { shell: sess.shell, command: command.clone(), cwd: cwd.clone(), timeout_s: b.timeout_s, confirm: true, wait: false, session: Some(sess.id.clone()), env: sess.env.clone() };

    if let Some(change) = parse_env(sess.shell, &command) {
        set_session(&ctx, &id, |s| match &change {
            EnvChange::Set(k, v) => {
                s.env.insert(k.clone(), v.clone());
            }
            EnvChange::Unset(k) => {
                s.env.remove(k);
            }
        });
        let job = finished_job(&ctx, &req, true, &[]);
        publish(&ctx);
        return Ok(Json(RunResp { job, cwd: session_cwd(&ctx, &id) }));
    }

    if let Some(arg) = parse_cd(sess.shell, &command) {
        if sess.shell.linux() {
            // Let bash do the cd (it knows symlinks, CDPATH, the WSL file system) and read back `pwd`.
            let probe = RunReq { command: format!("{command} && pwd"), ..req.clone() };
            let (job, mut done) = start_job(&ctx, probe)?;
            if let Some(e) = jobs().lock().get(&job) {
                e.job.lock().command = command.clone();
            }
            if tokio::time::timeout(Duration::from_secs(10), done.wait_for(|d| *d)).await.is_ok() {
                let dir = jobs().lock().get(&job).and_then(|e| {
                    let j = e.job.lock();
                    (j.status == "success").then(|| j.lines.iter().rev().find(|l| l.stream == "stdout").map(|l| l.line.trim().to_string())).flatten()
                });
                if let Some(dir) = dir.filter(|d| d.starts_with('/')) {
                    set_session(&ctx, &id, |s| s.cwd = Some(dir));
                    publish(&ctx);
                }
            }
            return Ok(Json(RunResp { job, cwd: session_cwd(&ctx, &id) }));
        }
        if sess.shell == ShellKind::Cmd && arg.is_empty() {
            let here = cwd.clone().unwrap_or_else(home);
            let job = finished_job(&ctx, &req, true, &[("stdout", here)]);
            publish(&ctx);
            return Ok(Json(RunResp { job, cwd }));
        }
        if let Some(dir) = resolve_dir(cfg!(windows), &home(), cwd.as_deref(), &arg) {
            let job = if std::path::Path::new(&dir).is_dir() {
                set_session(&ctx, &id, |s| s.cwd = Some(dir));
                finished_job(&ctx, &req, true, &[])
            } else {
                let msg = match sess.shell {
                    ShellKind::Cmd => "The system cannot find the path specified.".to_string(),
                    _ => format!("Set-Location : Cannot find path '{dir}' because it does not exist."),
                };
                finished_job(&ctx, &req, false, &[("stderr", msg)])
            };
            publish(&ctx);
            return Ok(Json(RunResp { job, cwd: session_cwd(&ctx, &id) }));
        }
    }

    let (job, _) = start_job(&ctx, req)?;
    Ok(Json(RunResp { job, cwd }))
}

// ------------------------------------------------------------------ job routes

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/shell/run", post(h_run))
        .route("/shell/jobs", get(h_jobs))
        .route("/shell/jobs/{id}", get(h_job).delete(h_delete_job))
        .route("/shell/jobs/{id}/cancel", post(h_cancel))
        .route("/shell/jobs/{id}/stdin", post(h_stdin))
        .route("/shell/sessions", get(h_sessions).post(h_new_session))
        .route("/shell/sessions/{id}", axum::routing::put(h_edit_session).delete(h_close_session))
        .route("/shell/sessions/{id}/run", post(h_session_run))
}

fn no_job() -> ApiError {
    ApiError::NotFound("No such job".into())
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
    Json(json!({"jobs": job_list()}))
}

async fn h_job(State(_ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Job>> {
    jobs().lock().get(&id).map(|e| Json(e.job.lock().snapshot(true))).ok_or_else(no_job)
}

async fn h_delete_job(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    {
        let mut g = jobs().lock();
        let e = g.get(&id).ok_or_else(no_job)?;
        if !*e.done.borrow() {
            return Err(ApiError::Conflict("Cancel it first".into()));
        }
        g.remove(&id);
    }
    publish(&ctx);
    Ok(Json(json!({"ok": true})))
}

/// Cancelling a finished job is a no-op; returns the job summary (plus `ok`).
async fn h_cancel(State(_ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let j = jobs().lock();
    let e = j.get(&id).ok_or_else(no_job)?;
    if !*e.done.borrow() {
        let _ = e.cancel.send(true);
    }
    let mut v = serde_json::to_value(e.job.lock().snapshot(false)).unwrap_or_default();
    v["ok"] = json!(true);
    Ok(Json(v))
}

#[derive(Deserialize)]
struct StdinReq {
    #[serde(default)]
    line: String,
    /// Don't echo it into the output (passwords). Prompts that look like password prompts are
    /// treated as secret regardless.
    #[serde(default)]
    secret: bool,
    /// Close stdin after this line (for programs that read until end-of-input).
    #[serde(default)]
    eof: bool,
}

async fn h_stdin(State(ctx): State<Ctx>, Path(id): Path<String>, Json(b): Json<StdinReq>) -> ApiResult<Json<Value>> {
    let (job, stdin, done) = {
        let g = jobs().lock();
        let e = g.get(&id).ok_or_else(no_job)?;
        let done = *e.done.borrow();
        (e.job.clone(), e.stdin.clone(), done)
    };
    if done {
        return Err(ApiError::Conflict("That command already finished".into()));
    }
    if b.line.len() > 8192 {
        return Err(ApiError::bad("That line is too long"));
    }
    if b.line.contains(['\n', '\r']) {
        return Err(ApiError::bad("Send one line at a time"));
    }
    let (secret, nl) = {
        let j = job.lock();
        let nl = if cfg!(windows) && !j.shell.linux() { "\r\n" } else { "\n" };
        (b.secret || j.tail.as_deref().is_some_and(looks_secret), nl)
    };
    let mut g = stdin.lock().await;
    let Some(pipe) = g.as_mut() else {
        return Err(ApiError::Conflict("This command doesn't take input".into()));
    };
    if !(b.eof && b.line.is_empty()) {
        let mut data = b.line.clone().into_bytes();
        data.extend_from_slice(nl.as_bytes());
        let res = async {
            pipe.write_all(&data).await?;
            pipe.flush().await
        }
        .await;
        // scrub our copy of a password
        data.iter_mut().for_each(|x| *x = 0);
        res.map_err(|_| ApiError::Conflict("The command stopped reading input".into()))?;
    }
    if b.eof {
        g.take();
    }
    drop(g);
    {
        let mut j = job.lock();
        j.partial = false;
        j.last_out_ms = now_ms();
        if !secret {
            j.push("stdin", &b.line);
        }
    }
    if !secret {
        ctx.hub().emit("shell.output", json!({"job": id, "line": b.line, "stream": "stdin"}));
    }
    publish(&ctx);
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
            a["wait"] = json!(true);
            let r: RunReq = serde_json::from_value(a).map_err(|e| ApiError::bad(format!("invalid args: {e}")))?;
            let (id, done) = start_job(&ctx, r)?;
            wait_result(&id, done).await
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ansi() {
        assert_eq!(strip_ansi("\x1b[1;32mok\x1b[0m done"), "ok done");
        assert_eq!(strip_ansi("\x1b]0;title\x07x"), "x");
        assert_eq!(strip_ansi("plain"), "plain");
    }

    #[test]
    fn job_preview_tail() {
        let r = RunReq { shell: ShellKind::Bash, command: "x".into(), cwd: None, timeout_s: None, confirm: true, wait: false, session: None, env: BTreeMap::new() };
        let mut j = Job::new("1".into(), &r, true);
        j.push("stdout", "   ");
        j.push("stdout", "\x1b[32mfirst\x1b[0m");
        j.push("stdin", "typed");
        j.push("stderr", "last");
        assert_eq!(j.preview.as_deref(), Some("first"));
        assert_eq!(j.tail.as_deref(), Some("last"));
        assert_eq!(j.output(), "   \n\x1b[32mfirst\x1b[0m\nlast");
    }

    #[test]
    fn waiting_heuristic() {
        assert!(looks_waiting(true, true, Some("Name"), 300));
        assert!(!looks_waiting(false, true, Some("Name:"), 9000));
        assert!(!looks_waiting(true, false, Some("Building..."), 9000));
        assert!(looks_waiting(true, false, Some("Continue? [Y/n]"), 2000));
        assert!(!looks_waiting(true, false, Some("Continue? [Y/n]"), 200));
        assert!(prompt_like("Enter password for x"));
        assert!(looks_secret("[sudo] password for tobin:"));
        assert!(!looks_secret("Name of the new folder:"));
    }

    #[test]
    fn cd_parsing() {
        use ShellKind::*;
        assert_eq!(parse_cd(Powershell, "cd ..").as_deref(), Some(".."));
        assert_eq!(parse_cd(Powershell, "Set-Location -LiteralPath 'C:\\My Dir'").as_deref(), Some("C:\\My Dir"));
        assert_eq!(parse_cd(Powershell, "sl").as_deref(), Some(""));
        assert_eq!(parse_cd(Cmd, "cd /d D:\\x").as_deref(), Some("D:\\x"));
        assert_eq!(parse_cd(Cmd, "cd..").as_deref(), Some(".."));
        assert_eq!(parse_cd(Cmd, "sl x"), None);
        assert_eq!(parse_cd(Bash, "cd ~/dev").as_deref(), Some("~/dev"));
        assert_eq!(parse_cd(Bash, "cd -"), None);
        assert_eq!(parse_cd(Bash, "cd x && ls"), None);
        assert_eq!(parse_cd(Powershell, "cdx"), None);
        assert_eq!(parse_cd(Powershell, "Get-ChildItem"), None);
    }

    #[test]
    fn dir_resolution_windows() {
        let home = "C:\\Users\\tobin";
        let r = |cwd: Option<&str>, a: &str| resolve_dir(true, home, cwd, a);
        assert_eq!(r(Some("C:\\Users\\tobin\\dev"), "..").as_deref(), Some("C:\\Users\\tobin"));
        assert_eq!(r(Some("C:\\Users\\tobin"), "dev\\alwayson").as_deref(), Some("C:\\Users\\tobin\\dev\\alwayson"));
        assert_eq!(r(Some("C:\\x"), "~").as_deref(), Some(home));
        assert_eq!(r(Some("C:\\x"), "").as_deref(), Some(home));
        assert_eq!(r(Some("C:\\x"), "$env:USERPROFILE\\Downloads").as_deref(), Some("C:\\Users\\tobin\\Downloads"));
        assert_eq!(r(Some("C:\\x"), "d:/games").as_deref(), Some("D:\\games"));
        assert_eq!(r(Some("D:\\a\\b"), "\\top").as_deref(), Some("D:\\top"));
        assert_eq!(r(Some("C:\\"), "..").as_deref(), Some("C:\\"));
        assert_eq!(r(Some("C:\\x"), "\\\\nas\\share\\a\\..\\b").as_deref(), Some("\\\\nas\\share\\b"));
        assert_eq!(r(Some("C:\\x"), "\"Program Files\"").as_deref(), Some("C:\\x\\Program Files"));
        assert_eq!(r(Some("C:\\x"), "-"), None);
        assert_eq!(r(Some("C:\\x"), "$foo"), None);
    }

    #[test]
    fn dir_resolution_posix() {
        let r = |cwd: Option<&str>, a: &str| resolve_dir(false, "/home/t", cwd, a);
        assert_eq!(r(Some("/home/t/dev"), "../x/./y").as_deref(), Some("/home/t/x/y"));
        assert_eq!(r(None, "src").as_deref(), Some("/home/t/src"));
        assert_eq!(r(Some("/"), "..").as_deref(), Some("/"));
        assert_eq!(r(Some("/a"), "~/b").as_deref(), Some("/home/t/b"));
        assert_eq!(r(Some("/a"), "/etc/").as_deref(), Some("/etc"));
    }

    #[test]
    fn env_parsing() {
        use EnvChange::*;
        use ShellKind::*;
        let s = |k: &str, v: &str| Some(Set(k.into(), v.into()));
        assert_eq!(parse_env(Bash, "export FOO=bar"), s("FOO", "bar"));
        assert_eq!(parse_env(Bash, "export FOO='a b'"), s("FOO", "a b"));
        assert_eq!(parse_env(Bash, "export FOO=$HOME"), None);
        assert_eq!(parse_env(Bash, "export FOO=1; ls"), None);
        assert_eq!(parse_env(Wsl, "unset FOO"), Some(Unset("FOO".into())));
        assert_eq!(parse_env(Powershell, "$env:RUST_LOG = 'debug'"), s("RUST_LOG", "debug"));
        assert_eq!(parse_env(Powershell, "$Env:X=\"it's\""), s("X", "it's"));
        assert_eq!(parse_env(Powershell, "$env:X = $y"), None);
        assert_eq!(parse_env(Powershell, "Remove-Item Env:\\X"), Some(Unset("X".into())));
        assert_eq!(parse_env(Cmd, "set FOO=a b"), s("FOO", "a b"));
        assert_eq!(parse_env(Cmd, "set \"FOO=x\""), s("FOO", "x"));
        assert_eq!(parse_env(Cmd, "set FOO="), Some(Unset("FOO".into())));
        assert_eq!(parse_env(Cmd, "set /a X=1+1"), None);
        assert_eq!(parse_env(Cmd, "set"), None);
        assert_eq!(parse_env(Bash, "export 1X=2"), None);
    }

    #[test]
    fn names() {
        assert_eq!(unique_name("PowerShell", &[]), "PowerShell");
        assert_eq!(unique_name("PowerShell", &["PowerShell", "PowerShell 2"]), "PowerShell 3");
        assert_eq!(ShellKind::parse("PowerShell"), Some(ShellKind::Powershell));
        assert_eq!(ShellKind::parse("zsh"), None);
        assert_eq!(bash_dir("~/my dir"), "~/'my dir'");
    }

    #[tokio::test]
    async fn pump_flushes_prompts() {
        let (mut w, r) = tokio::io::duplex(64);
        let got = Arc::new(Mutex::new(Vec::<(String, bool)>::new()));
        let g2 = got.clone();
        let sink = move |l: &str, _err: bool, partial: bool| g2.lock().push((l.to_string(), partial));
        let writer = async move {
            w.write_all(b"one\r\ntwo\nName: ").await.unwrap();
            tokio::time::sleep(Duration::from_millis(600)).await;
            w.write_all(b"done").await.unwrap();
            drop(w);
        };
        let (res, _) = tokio::join!(pump(r, false, &sink), writer);
        res.unwrap();
        let got = got.lock().clone();
        assert_eq!(got, vec![("one".into(), false), ("two".into(), false), ("Name:".into(), true), ("done".into(), false)]);
    }
}
