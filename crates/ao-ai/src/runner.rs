//! agy process manager: warm pool of persistent `--input-format stream-json` sessions, queueing,
//! timeouts, cancellation, tool guard and usage accounting.
//!
//! Latency (measured in WSL, gemini-3.8-flash-low): cold process start + first turn ≈ 7–9 s;
//! a turn on a warm session ≈ 1.6–3 s; image turns (agent opens the file) ≈ 4–5 s.
//! Each warm session keeps its conversation, so the runner recycles it after
//! `max_turns_per_session` turns or `max_session_tokens` input tokens, and every prompt starts
//! with a "new independent request" marker.
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::{mpsc, Notify, OwnedSemaphorePermit, Semaphore};
use tokio_util::sync::CancellationToken;

use crate::agy::AgyRef;
use crate::config::AiConfig;
use crate::prompts;
use crate::purdue::{Purdue, MODEL_LABEL};
use crate::openai::OpenAi;

/// Tools the sandboxed agent may start. Anything else (browser, subagents, workflows, image
/// generation, MCP…) kills the session immediately. Shell/writes/URL fetches are additionally
/// denied by agy's own permission rules (see `Agy::sandbox_settings`).
const SAFE_TOOLS: &[&str] = &["read_file", "view_file", "list_dir", "search_web", "update_steps", "finish", "wait", "find_by_name", "grep_search"];

/// Optional structured output schema (one agy process per schema, since `--json-schema` is a
/// process flag).
#[derive(Debug, Clone, Copy)]
pub struct Schema {
    pub name: &'static str,
    pub json: &'static str,
}

#[derive(Default)]
pub struct Input {
    pub text: String,
    pub images: Vec<Image>,
}

impl From<String> for Input {
    fn from(text: String) -> Self {
        Self { text, images: vec![] }
    }
}

pub struct Image {
    pub bytes: Vec<u8>,
    pub media_type: &'static str,
    pub label: String,
    pub agy_path: Option<String>,
}

pub struct TurnSpec {
    /// Feature label for accounting (`chat`, `command`, `briefing`…).
    pub feature: &'static str,
    pub model: String,
    pub schema: Option<Schema>,
    pub input: Input,
    pub timeout: Option<Duration>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Usage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub thinking_tokens: u64,
    pub cache_read_tokens: u64,
}

impl Usage {
    fn from_json(v: Option<&Value>) -> Self {
        let g = |k: &str| v.and_then(|v| v.get(k)).and_then(Value::as_u64).unwrap_or(0);
        Self { input_tokens: g("input_tokens"), output_tokens: g("output_tokens"), thinking_tokens: g("thinking_tokens"), cache_read_tokens: g("cache_read_tokens") }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct TurnResult {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub structured: Option<Value>,
    pub model: String,
    pub usage: Usage,
    pub latency_ms: u64,
    pub first_delta_ms: Option<u64>,
    /// Served by an already running session.
    pub warm: bool,
    pub tools: Vec<String>,
}

enum TurnErr {
    /// Request cancelled mid-turn; the session may be drained and reused.
    Cancelled,
    /// Session is unusable (process died, error result, blocked tool, timeout).
    Fatal(String),
}

enum PrimaryError {
    BeforeReply(String),
    Final(String),
}

struct Session {
    id: u64,
    key: String,
    model: String,
    child: Child,
    stdin: Option<ChildStdin>,
    rx: mpsc::UnboundedReceiver<Value>,
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
    turns: u32,
    spawned: Instant,
    last_used: Instant,
    last_input_tokens: u64,
    primed: bool,
    _permit: OwnedSemaphorePermit,
}

impl Session {
    fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn stderr(&self) -> String {
        self.stderr_tail.lock().iter().cloned().collect::<Vec<_>>().join(" | ")
    }

    fn kill(mut self) {
        drop(self.stdin.take());
        let _ = self.child.start_kill();
        // reap in the background
        tokio::spawn(async move {
            let _ = tokio::time::timeout(Duration::from_secs(5), self.child.wait()).await;
        });
    }

    async fn turn(
        &mut self,
        prompt: &str,
        deltas: Option<&mpsc::Sender<String>>,
        cancel: &CancellationToken,
        timeout: Duration,
        t0: Instant,
        first: &mut Option<u64>,
    ) -> Result<(String, Option<Value>, Usage, Vec<String>), TurnErr> {
        let line = json!({"event": "user", "message": {"role": "user", "content": prompt}}).to_string() + "\n";
        let stdin = self.stdin.as_mut().ok_or_else(|| TurnErr::Fatal("stdin closed".into()))?;
        if let Err(e) = stdin.write_all(line.as_bytes()).await {
            return Err(TurnErr::Fatal(format!("agy stdin: {e}; {}", self.stderr())));
        }
        let _ = stdin.flush().await;
        self.turns += 1;
        self.last_used = Instant::now();
        let deadline = tokio::time::Instant::now() + timeout;
        let mut text = String::new();
        let mut tools = Vec::new();
        loop {
            let ev = tokio::select! {
                ev = self.rx.recv() => ev,
                _ = cancel.cancelled() => return Err(TurnErr::Cancelled),
                _ = tokio::time::sleep_until(deadline) => return Err(TurnErr::Fatal(format!("timed out after {}s", timeout.as_secs()))),
            };
            let Some(ev) = ev else {
                return Err(TurnErr::Fatal(format!("agy exited: {}", self.stderr())));
            };
            match ev.get("event").and_then(Value::as_str) {
                Some("step_update") => {
                    let su = &ev["step_update"];
                    let step_type = su.get("step_type").and_then(Value::as_str).unwrap_or("");
                    if step_type == "agent_response" {
                        if let Some(d) = su.get("text_delta").and_then(Value::as_str) {
                            if first.is_none() {
                                *first = Some(t0.elapsed().as_millis() as u64);
                            }
                            text.push_str(d);
                            if let Some(tx) = deltas {
                                if tx.send(d.to_string()).await.is_err() {
                                    return Err(TurnErr::Cancelled);
                                }
                            }
                        }
                    } else if step_type == "tool" && su.get("state").and_then(Value::as_str) == Some("ACTIVE") {
                        let name = su.get("tool_name").and_then(Value::as_str).unwrap_or("?").to_string();
                        if !SAFE_TOOLS.contains(&name.as_str()) {
                            tracing::warn!("ai: model tried blocked tool {name}; killing session");
                            return Err(TurnErr::Fatal(format!("model tried to use blocked tool `{name}`")));
                        }
                        tools.push(name);
                    }
                }
                Some("result") => {
                    let r = &ev["result"];
                    let usage = Usage::from_json(r.get("usage"));
                    self.last_input_tokens = usage.input_tokens + usage.cache_read_tokens;
                    if r.get("status").and_then(Value::as_str) != Some("SUCCESS") {
                        let err = r.get("error").map(|e| e.as_str().map(str::to_string).unwrap_or_else(|| e.to_string())).unwrap_or_else(|| "agy turn failed".into());
                        return Err(TurnErr::Fatal(err));
                    }
                    let resp = r.get("response").and_then(Value::as_str).unwrap_or("").to_string();
                    let out = if resp.trim().is_empty() { text } else { resp };
                    return Ok((out.trim().to_string(), r.get("structured_output").cloned(), usage, tools));
                }
                _ => {}
            }
        }
    }

    /// After a cancel: read until the in-flight turn finishes.
    async fn drain(&mut self, timeout: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            match tokio::time::timeout_at(deadline, self.rx.recv()).await {
                Ok(Some(ev)) => match ev.get("event").and_then(Value::as_str) {
                    Some("result") => return ev["result"].get("status").and_then(Value::as_str) == Some("SUCCESS"),
                    Some("step_update") => {
                        let su = &ev["step_update"];
                        if su.get("step_type").and_then(Value::as_str) == Some("tool") {
                            let name = su.get("tool_name").and_then(Value::as_str).unwrap_or("");
                            if !SAFE_TOOLS.contains(&name) {
                                return false;
                            }
                        }
                    }
                    _ => {}
                },
                _ => return false,
            }
        }
    }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ModelStats {
    pub calls: u64,
    pub errors: u64,
    pub cold_starts: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub avg_latency_ms: u64,
    pub avg_first_delta_ms: u64,
    #[serde(skip)]
    total_latency: u64,
    #[serde(skip)]
    total_first: u64,
    #[serde(skip)]
    first_count: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecentCall {
    pub ts: i64,
    pub feature: &'static str,
    pub model: String,
    pub warm: bool,
    pub ok: bool,
    pub latency_ms: u64,
    pub first_delta_ms: Option<u64>,
    pub input_tokens: u64,
    pub output_tokens: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionInfo {
    pub id: u64,
    pub model: String,
    pub schema: Option<String>,
    pub state: &'static str,
    pub turns: u32,
    pub age_s: u64,
    pub idle_s: u64,
}

/// `(model, schema, last used)` of a recently used session key.
type RecentKey = (String, Option<Schema>, Instant);

#[derive(Debug, Clone, Serialize)]
pub struct RunnerStatus {
    pub sessions: Vec<SessionInfo>,
    pub busy: usize,
    pub spawning: usize,
    pub queued: usize,
    pub max_processes: usize,
    pub warm_keys: Vec<String>,
    pub stats: HashMap<String, ModelStats>,
    pub recent: Vec<RecentCall>,
}

pub struct Runner {
    agy: AgyRef,
    pub(crate) purdue: Purdue,
    pub(crate) openai: OpenAi,
    cfg: Arc<parking_lot::RwLock<AiConfig>>,
    idle: Mutex<HashMap<String, Vec<Session>>>,
    busy_info: Mutex<HashMap<u64, SessionInfo>>,
    procs: Arc<Semaphore>,
    max_processes: usize,
    notify: Notify,
    spawning: AtomicUsize,
    queued: AtomicUsize,
    next_id: AtomicU64,
    /// key → (model, schema, last used)
    recent_keys: Mutex<HashMap<String, RecentKey>>,
    primary_failures: Mutex<HashMap<String, Instant>>,
    stats: Mutex<HashMap<String, ModelStats>>,
    recent: Mutex<VecDeque<RecentCall>>,
}

pub type RunnerRef = Arc<Runner>;

fn key_of(model: &str, schema: Option<Schema>, effort: Option<&str>) -> String {
    format!("{model}|{}|{}", schema.map(|s| s.name).unwrap_or(""), effort.unwrap_or(""))
}

impl Runner {
    pub(crate) fn new(agy: AgyRef, cfg: Arc<parking_lot::RwLock<AiConfig>>, purdue: Purdue, openai: OpenAi) -> RunnerRef {
        let max = cfg.read().max_processes.clamp(1, 8);
        Arc::new(Self {
            agy,
            purdue,
            openai,
            cfg,
            idle: Default::default(),
            busy_info: Default::default(),
            procs: Arc::new(Semaphore::new(max)),
            max_processes: max,
            notify: Notify::new(),
            spawning: AtomicUsize::new(0),
            queued: AtomicUsize::new(0),
            next_id: AtomicU64::new(1),
            recent_keys: Default::default(),
            primary_failures: Default::default(),
            stats: Default::default(),
            recent: Default::default(),
        })
    }

    pub(crate) fn backup_available(&self, cfg: &AiConfig) -> bool {
        cfg.enabled && cfg.purdue_backup_enabled && self.purdue.configured()
    }

    pub(crate) fn primary_unavailable(&self, model: &str) -> Option<&'static str> {
        if self.agy.path().is_none() {
            Some("Antigravity CLI unavailable")
        } else if self.agy.quota_failed() {
            Some("Antigravity usage check failed")
        } else if self.agy.quota_for_model(model) == Some(0.0) {
            Some("Antigravity model quota exhausted")
        } else if self.primary_failures.lock().get(model).is_some_and(|at| at.elapsed() < Duration::from_secs(60)) {
            Some("Antigravity recently failed to reply")
        } else {
            None
        }
    }

    /// Mark a model as "in use" so the maintenance loop keeps a warm session for it.
    pub fn touch(&self, model: &str, schema: Option<Schema>) {
        if model.starts_with("purdue:") || model.starts_with("openai:") || self.agy.path().is_none() {
            return;
        }
        let effort = self.cfg.read().effort.clone();
        let key = key_of(model, schema, effort.as_deref());
        self.recent_keys.lock().insert(key, (model.to_string(), schema, Instant::now()));
    }

    async fn spawn(&self, key: &str, model: &str, schema: Option<Schema>, permit: OwnedSemaphorePermit) -> Result<Session, String> {
        let cfg = self.cfg.read().clone();
        let mut args: Vec<String> = vec![
            "--settings".into(),
            crate::agy::Agy::sandbox_settings(),
            "--disable-slash-commands".into(),
            "--input-format".into(),
            "stream-json".into(),
            "--output-format".into(),
            "stream-json".into(),
            "--model".into(),
            model.into(),
        ];
        if let Some(e) = &cfg.effort {
            args.push("--effort".into());
            args.push(e.clone());
        }
        if let Some(s) = schema {
            args.push("--json-schema".into());
            args.push(s.json.into());
        }
        args.push("-p=".into());
        let mut c = self.agy.command(&cfg, &args).ok_or("agy not found")?;
        c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = c.spawn().map_err(|e| format!("spawn agy: {e}"))?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                let l = l.trim();
                if l.starts_with('{') {
                    if let Ok(v) = serde_json::from_str::<Value>(l) {
                        if tx.send(v).is_err() {
                            break;
                        }
                    }
                } else if !l.is_empty() {
                    tracing::debug!("agy: {l}");
                }
            }
        });
        let tail: Arc<Mutex<VecDeque<String>>> = Default::default();
        let tail2 = tail.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                let mut t = tail2.lock();
                if t.len() >= 6 {
                    t.pop_front();
                }
                t.push_back(l.chars().take(300).collect());
            }
        });
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        tracing::info!("ai: spawned agy session #{id} ({key})");
        Ok(Session {
            id,
            key: key.into(),
            model: model.into(),
            child,
            stdin,
            rx,
            stderr_tail: tail,
            turns: 0,
            spawned: Instant::now(),
            last_used: Instant::now(),
            last_input_tokens: 0,
            primed: false,
            _permit: permit,
        })
    }

    fn pop_idle(&self, key: &str) -> Option<Session> {
        let mut idle = self.idle.lock();
        let list = idle.get_mut(key)?;
        while let Some(mut s) = list.pop() {
            if s.alive() {
                return Some(s);
            }
            s.kill();
        }
        None
    }

    /// Kill one idle session of another key (least recently used) to free a process slot.
    fn evict_other(&self, key: &str) -> bool {
        let mut idle = self.idle.lock();
        let victim = idle
            .iter()
            .filter(|(k, v)| k.as_str() != key && !v.is_empty())
            .flat_map(|(k, v)| v.iter().enumerate().map(move |(i, s)| (k.clone(), i, s.last_used)))
            .min_by_key(|(_, _, t)| *t);
        if let Some((k, i, _)) = victim {
            let s = idle.get_mut(&k).unwrap().remove(i);
            s.kill();
            return true;
        }
        false
    }

    async fn acquire(&self, key: &str, model: &str, schema: Option<Schema>, cancel: &CancellationToken) -> Result<(Session, bool), String> {
        let wait = Duration::from_secs(self.cfg.read().queue_timeout_s.max(5));
        let deadline = tokio::time::Instant::now() + wait;
        self.queued.fetch_add(1, Ordering::Relaxed);
        let res = loop {
            if let Some(s) = self.pop_idle(key) {
                break Ok((s, true));
            }
            if let Ok(permit) = self.procs.clone().try_acquire_owned() {
                self.spawning.fetch_add(1, Ordering::Relaxed);
                let r = self.spawn(key, model, schema, permit).await;
                self.spawning.fetch_sub(1, Ordering::Relaxed);
                break r.map(|s| (s, false));
            }
            if self.evict_other(key) {
                continue;
            }
            tokio::select! {
                _ = self.notify.notified() => {}
                _ = tokio::time::sleep(Duration::from_millis(500)) => {}
                _ = cancel.cancelled() => break Err("cancelled".into()),
                _ = tokio::time::sleep_until(deadline) => break Err("AI is busy (all agy sessions in use); try again".into()),
            }
        };
        self.queued.fetch_sub(1, Ordering::Relaxed);
        res
    }

    /// Return a session to the pool (or recycle it).
    fn release(&self, mut s: Session) {
        let cfg = self.cfg.read().clone();
        let worn = s.turns >= cfg.max_turns_per_session
            || s.last_input_tokens > cfg.max_session_tokens
            || s.spawned.elapsed() > Duration::from_secs(cfg.max_session_age_s);
        if worn || !s.alive() {
            tracing::debug!("ai: recycling session #{} after {} turns", s.id, s.turns);
            s.kill();
        } else {
            self.idle.lock().entry(s.key.clone()).or_default().push(s);
        }
        self.notify.notify_waiters();
    }

    /// Run one prompt. Streams text deltas to `deltas` (if given). Cancelling `cancel` (or dropping
    /// the delta receiver) stops waiting; the in-flight turn is drained in the background and the
    /// session reused.
    pub async fn run(self: &Arc<Self>, spec: TurnSpec, deltas: Option<mpsc::Sender<String>>, cancel: CancellationToken) -> Result<TurnResult, String> {
        let cfg = self.cfg.read().clone();
        if spec.model.starts_with("purdue:") {
            if !self.purdue.configured() { return Err("Purdue provider is not configured".into()); }
            let started = Instant::now();
            return self.purdue.run(&spec, deltas.as_ref(), &cancel, spec.timeout.unwrap_or(Duration::from_secs(cfg.turn_timeout_s.max(10))), started).await;
        }
        if spec.model.starts_with("openai:") {
            if !self.openai.configured() { return Err("OpenAI provider is not configured".into()); }
            let started = Instant::now();
            return self.openai.run(&spec, deltas.as_ref(), &cancel, spec.timeout.unwrap_or(Duration::from_secs(cfg.turn_timeout_s.max(10))), started).await;
        }
        let backup = self.backup_available(&cfg);
        let timeout = spec.timeout.unwrap_or(Duration::from_secs(cfg.turn_timeout_s.max(10)));
        let request_started = Instant::now();
        self.agy.refresh_quota(cfg);
        let failure = if let Some(reason) = backup.then(|| self.primary_unavailable(&spec.model)).flatten() {
            reason.to_string()
        } else {
            match self.run_agy(&spec, deltas.as_ref(), &cancel, timeout, !backup).await {
                Ok(result) => return Ok(result),
                Err(PrimaryError::Final(e)) => return Err(e),
                Err(PrimaryError::BeforeReply(e)) => {
                    let mut failures = self.primary_failures.lock();
                    failures.retain(|_, at| at.elapsed() < Duration::from_secs(60));
                    failures.insert(spec.model.clone(), Instant::now());
                    e
                }
            }
        };
        if !backup || !self.backup_available(&self.cfg.read()) {
            return Err(failure);
        }
        if cancel.is_cancelled() {
            return Err("cancelled".into());
        }
        let started = Instant::now();
        let result = self.purdue.run(&spec, deltas.as_ref(), &cancel, timeout, started).await;
        match result {
            Ok(mut r) => {
                self.record(spec.feature, MODEL_LABEL, true, false, started, r.first_delta_ms, &r.usage, None);
                // The response timing includes the wait for the primary.
                let primary_ms = started.duration_since(request_started).as_millis() as u64;
                r.latency_ms += primary_ms;
                r.first_delta_ms = r.first_delta_ms.map(|ms| ms + primary_ms);
                Ok(r)
            }
            Err(e) => {
                self.record(spec.feature, MODEL_LABEL, false, false, started, None, &Usage::default(), Some(e.clone()));
                if e == "cancelled" { Err(e) } else { Err(format!("{failure}. Backup: {e}")) }
            }
        }
    }

    async fn run_agy(
        self: &Arc<Self>,
        spec: &TurnSpec,
        deltas: Option<&mpsc::Sender<String>>,
        cancel: &CancellationToken,
        timeout: Duration,
        retry_warm: bool,
    ) -> Result<TurnResult, PrimaryError> {
        if self.agy.path().is_none() {
            return Err(PrimaryError::BeforeReply("Antigravity CLI unavailable".into()));
        }
        let effort = self.cfg.read().effort.clone();
        let key = key_of(&spec.model, spec.schema, effort.as_deref());
        let mut input = spec.input.text.clone();
        for image in &spec.input.images {
            let path = image.agy_path.as_ref().ok_or_else(|| PrimaryError::BeforeReply("Could not stage an image for Antigravity".into()))?;
            input.push_str(&format!("\n[Attached image ({}) at {path} — open exactly this file with your file viewer before answering]", image.label));
        }
        self.touch(&spec.model, spec.schema);
        let t0 = Instant::now();
        let mut attempt = 0;
        loop {
            attempt += 1;
            let (mut s, warm) = match self.acquire(&key, &spec.model, spec.schema, cancel).await {
                Ok(v) => v,
                Err(e) => {
                    self.record(spec.feature, &spec.model, false, false, t0, None, &Usage::default(), Some(e.clone()));
                    return if e == "cancelled" || (retry_warm && e.starts_with("AI is busy")) { Err(PrimaryError::Final(e)) } else { Err(PrimaryError::BeforeReply(e)) };
                }
            };
            self.busy_info.lock().insert(
                s.id,
                SessionInfo { id: s.id, model: s.model.clone(), schema: spec.schema.map(|x| x.name.to_string()), state: "busy", turns: s.turns, age_s: s.spawned.elapsed().as_secs(), idle_s: 0 },
            );
            let prompt = if s.primed {
                format!("{}\n\n{input}", prompts::NEW_REQUEST)
            } else {
                format!("{}\n\n{}\n\n{input}", prompts::PREAMBLE, prompts::NEW_REQUEST)
            };
            s.primed = true;
            let mut first = None;
            let r = s.turn(&prompt, deltas, cancel, timeout, t0, &mut first).await;
            self.busy_info.lock().remove(&s.id);
            match r {
                Ok((text, structured, usage, tools)) => {
                    self.record(spec.feature, &spec.model, true, warm, t0, first, &usage, None);
                    let res = TurnResult {
                        text,
                        structured,
                        model: spec.model.clone(),
                        usage,
                        latency_ms: t0.elapsed().as_millis() as u64,
                        first_delta_ms: first,
                        warm,
                        tools,
                    };
                    self.release(s);
                    return Ok(res);
                }
                Err(TurnErr::Cancelled) => {
                    self.record(spec.feature, &spec.model, false, warm, t0, first, &Usage::default(), Some("cancelled".into()));
                    let me = self.clone();
                    tokio::spawn(async move {
                        if s.drain(Duration::from_secs(90)).await {
                            me.release(s);
                        } else {
                            s.kill();
                            me.notify.notify_waiters();
                        }
                    });
                    return Err(PrimaryError::Final("cancelled".into()));
                }
                Err(TurnErr::Fatal(e)) => {
                    let produced = first.is_some();
                    s.kill();
                    self.notify.notify_waiters();
                    // A pooled session that died before producing anything (stale process,
                    // expired auth refresh…) – retry once on a fresh one.
                    if retry_warm && warm && !produced && attempt == 1 && !cancel.is_cancelled() && !e.contains("blocked tool") {
                        tracing::info!("ai: warm session failed ({e}); retrying cold");
                        continue;
                    }
                    self.record(spec.feature, &spec.model, false, warm, t0, first, &Usage::default(), Some(e.clone()));
                    return if produced || e.contains("blocked tool") { Err(PrimaryError::Final(e)) } else { Err(PrimaryError::BeforeReply(e)) };
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn record(&self, feature: &'static str, model: &str, ok: bool, warm: bool, t0: Instant, first: Option<u64>, usage: &Usage, error: Option<String>) {
        let latency = t0.elapsed().as_millis() as u64;
        crate::usage_log::record(feature, model, ok, usage.input_tokens + usage.cache_read_tokens, usage.output_tokens);
        {
            let mut st = self.stats.lock();
            let m = st.entry(model.to_string()).or_default();
            m.calls += 1;
            if !ok {
                m.errors += 1;
            }
            if !warm {
                m.cold_starts += 1;
            }
            m.input_tokens += usage.input_tokens + usage.cache_read_tokens;
            m.output_tokens += usage.output_tokens;
            if ok {
                m.total_latency += latency;
                let okc = (m.calls - m.errors).max(1);
                m.avg_latency_ms = m.total_latency / okc;
                if let Some(f) = first {
                    m.total_first += f;
                    m.first_count += 1;
                    m.avg_first_delta_ms = m.total_first / m.first_count;
                }
            }
        }
        let mut r = self.recent.lock();
        if r.len() >= 40 {
            r.pop_front();
        }
        r.push_back(RecentCall {
            ts: ao_core::now_ms(),
            feature,
            model: model.to_string(),
            warm,
            ok,
            latency_ms: latency,
            first_delta_ms: first,
            input_tokens: usage.input_tokens + usage.cache_read_tokens,
            output_tokens: usage.output_tokens,
            error,
        });
    }

    /// Clear the in-memory call counters and recent-call list (`POST /ai/usage/reset`).
    pub fn reset_stats(&self) {
        self.stats.lock().clear();
        self.recent.lock().clear();
    }

    pub fn status(&self) -> RunnerStatus {
        let mut sessions: Vec<SessionInfo> = self.busy_info.lock().values().cloned().collect();
        for list in self.idle.lock().values() {
            for s in list {
                let schema = s.key.split('|').nth(1).filter(|x| !x.is_empty()).map(str::to_string);
                sessions.push(SessionInfo {
                    id: s.id,
                    model: s.model.clone(),
                    schema,
                    state: "idle",
                    turns: s.turns,
                    age_s: s.spawned.elapsed().as_secs(),
                    idle_s: s.last_used.elapsed().as_secs(),
                });
            }
        }
        sessions.sort_by_key(|s| s.id);
        let busy = self.busy_info.lock().len();
        RunnerStatus {
            sessions,
            busy,
            spawning: self.spawning.load(Ordering::Relaxed),
            queued: self.queued.load(Ordering::Relaxed),
            max_processes: self.max_processes,
            warm_keys: self.warm_targets().into_iter().map(|(k, _, _)| k).collect(),
            stats: self.stats.lock().clone(),
            recent: self.recent.lock().iter().rev().cloned().collect(),
        }
    }

    pub fn warm_count(&self) -> usize {
        self.idle.lock().values().map(Vec::len).sum()
    }

    /// Keys to keep warm: used within the keep-alive window, most recent first (max 3).
    fn warm_targets(&self) -> Vec<(String, String, Option<Schema>)> {
        let cfg = self.cfg.read().clone();
        if self.agy.path().is_none() || cfg.warm_keepalive_min == 0 || cfg.warm_per_model == 0 {
            return vec![];
        }
        let window = Duration::from_secs(cfg.warm_keepalive_min * 60);
        let effort = cfg.effort.clone();
        let backup = self.backup_available(&cfg);
        let mut keys: Vec<(String, String, Option<Schema>, Instant)> = self
            .recent_keys
            .lock()
            .iter()
            .filter(|(k, (m, s, t))| t.elapsed() < window && **k == key_of(m, *s, effort.as_deref()))
            .filter(|(_, (m, _, _))| !backup || self.primary_unavailable(m).is_none())
            .map(|(k, (m, s, t))| (k.clone(), m.clone(), *s, *t))
            .collect();
        keys.sort_by_key(|k| std::cmp::Reverse(k.3));
        keys.truncate(3.min(self.max_processes.saturating_sub(1)).max(1));
        keys.into_iter().map(|(k, m, s, _)| (k, m, s)).collect()
    }

    /// Periodic housekeeping: reap dead/expired sessions, pre-warm hot keys.
    pub async fn maintain(self: &Arc<Self>) {
        let cfg = self.cfg.read().clone();
        let targets = self.warm_targets();
        let target_keys: Vec<&String> = targets.iter().map(|t| &t.0).collect();
        {
            let mut idle = self.idle.lock();
            for (key, list) in idle.iter_mut() {
                let keep = if target_keys.contains(&key) { cfg.warm_per_model } else { 0 };
                let mut kept = Vec::new();
                for mut s in list.drain(..) {
                    let expired = s.spawned.elapsed() > Duration::from_secs(cfg.max_session_age_s);
                    let idle_too_long = s.last_used.elapsed() > Duration::from_secs(cfg.idle_timeout_s);
                    if !s.alive() || expired || (idle_too_long && kept.len() >= keep) {
                        s.kill();
                    } else {
                        kept.push(s);
                    }
                }
                // trim surplus beyond warm target that are idle for a while
                while kept.len() > keep.max(1) {
                    if let Some(s) = kept.iter().position(|s| s.last_used.elapsed() > Duration::from_secs(60)).map(|i| kept.remove(i)) {
                        s.kill();
                    } else {
                        break;
                    }
                }
                *list = kept;
            }
            idle.retain(|_, v| !v.is_empty());
        }
        if self.agy.path().is_none() || !cfg.enabled {
            return;
        }
        for (key, model, schema) in targets {
            let have = self.idle.lock().get(&key).map(Vec::len).unwrap_or(0);
            if have >= cfg.warm_per_model || self.spawning.load(Ordering::Relaxed) > 0 {
                continue;
            }
            // leave one slot free for on-demand requests
            if self.procs.available_permits() <= 1 {
                break;
            }
            let Ok(permit) = self.procs.clone().try_acquire_owned() else { break };
            let me = self.clone();
            self.spawning.fetch_add(1, Ordering::Relaxed);
            tokio::spawn(async move {
                let r = me.prewarm(&key, &model, schema, permit).await;
                me.spawning.fetch_sub(1, Ordering::Relaxed);
                if let Err(e) = r {
                    tracing::warn!("ai: prewarm {key} failed: {e}");
                }
            });
        }
    }

    async fn prewarm(self: &Arc<Self>, key: &str, model: &str, schema: Option<Schema>, permit: OwnedSemaphorePermit) -> Result<(), String> {
        let t0 = Instant::now();
        let mut s = self.spawn(key, model, schema, permit).await?;
        let prompt = format!("{}\n\n{}", prompts::PREAMBLE, prompts::PRIME);
        let mut first = None;
        match s.turn(&prompt, None, &CancellationToken::new(), Duration::from_secs(90), t0, &mut first).await {
            Ok(_) => {
                s.primed = true;
                tracing::info!("ai: session #{} warm in {} ms", s.id, t0.elapsed().as_millis());
                self.idle.lock().entry(s.key.clone()).or_default().push(s);
                self.notify.notify_waiters();
                Ok(())
            }
            Err(TurnErr::Fatal(e)) => {
                s.kill();
                Err(e)
            }
            Err(TurnErr::Cancelled) => {
                s.kill();
                Err("cancelled".into())
            }
        }
    }

    /// Kill every session (settings changed, shutdown).
    pub fn flush(&self) {
        self.primary_failures.lock().clear();
        let all: Vec<Session> = self.idle.lock().drain().flat_map(|(_, v)| v).collect();
        for s in all {
            s.kill();
        }
        self.notify.notify_waiters();
    }
}
