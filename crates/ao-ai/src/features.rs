//! Feature implementations: prompt construction + post-processing.
use ao_core::{cmd, ApiError};
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

use crate::context::{self, clip, clip_str, DigestOpts};
use crate::protocol::{extract_json, Proposal, Proposed};
use crate::runner::{Image, Input, TurnSpec};
use crate::sse::{Finished, Job, Tx};
use parking_lot::Mutex;
use crate::threads::Message;
use crate::{hints, memory, prompts, Ai};

fn digest_text(ai: &Ai, opts: &DigestOpts) -> String {
    serde_json::to_string(&context::digest(&ai.ctx, opts)).unwrap_or_default()
}

// ---------------------------------------------------------------- images

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Attachment {
    Image {
        data_base64: String,
        #[serde(default)]
        name: Option<String>,
    },
    Screen,
    Camera,
}

impl Attachment {
    fn kind(&self) -> &'static str {
        match self {
            Attachment::Image { .. } => "image",
            Attachment::Screen => "screen",
            Attachment::Camera => "camera",
        }
    }
}

fn decode_b64(s: &str) -> Result<Vec<u8>, String> {
    let s = s.trim();
    let s = if s.starts_with("data:") { s.split_once(',').map(|x| x.1).unwrap_or(s) } else { s };
    let cleaned: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    base64::engine::general_purpose::STANDARD.decode(cleaned.as_bytes()).map_err(|e| format!("invalid base64 image: {e}"))
}

fn sniff_ext(b: &[u8]) -> &'static str {
    if b.starts_with(&[0x89, b'P', b'N', b'G']) {
        "png"
    } else if b.starts_with(b"RIFF") && b.len() > 12 && &b[8..12] == b"WEBP" {
        "webp"
    } else if b.starts_with(b"GIF8") {
        "gif"
    } else {
        "jpg"
    }
}

/// Pull image bytes out of an action result (`screen.screenshot` / `camera.snapshot`), which may
/// return base64 (plain or data URL) under various keys, or a file path on the host.
async fn image_from_result(v: &Value) -> Result<Vec<u8>, String> {
    const B64_KEYS: &[&str] = &["data_base64", "jpeg_base64", "image_base64", "base64", "jpeg", "png", "image", "data", "data_url"];
    const PATH_KEYS: &[&str] = &["path", "file", "file_path"];
    if let Some(s) = v.as_str() {
        if s.len() > 200 {
            return decode_b64(s);
        }
        return tokio::fs::read(s).await.map_err(|e| format!("reading {s}: {e}"));
    }
    for k in B64_KEYS {
        if let Some(s) = v.get(*k).and_then(Value::as_str) {
            if s.len() > 100 {
                return decode_b64(s);
            }
        }
    }
    for k in PATH_KEYS {
        if let Some(p) = v.get(*k).and_then(Value::as_str) {
            return tokio::fs::read(p).await.map_err(|e| format!("reading {p}: {e}"));
        }
    }
    if let Some(inner) = v.get("result") {
        return Box::pin(image_from_result(inner)).await;
    }
    Err("capture action returned no image".into())
}

const SCREEN_ACTIONS: &[&str] = &["screen.screenshot", "screen.capture", "screen.snapshot"];
const CAMERA_ACTIONS: &[&str] = &["camera.snapshot", "camera.capture", "camera.photo"];

async fn capture(ai: &Ai, source: &str) -> Result<Vec<u8>, String> {
    let candidates = if source == "camera" { CAMERA_ACTIONS } else { SCREEN_ACTIONS };
    let Some(id) = candidates.iter().find(|id| ai.ctx.actions().spec(id).is_some()) else {
        return Err(format!("{source} capture is not available on this computer"));
    };
    let r = ai.ctx.actions().run(ai.ctx.clone(), id, json!({"format": "jpeg", "max_width": 1600, "quality": 80})).await.map_err(|e| e.to_string())?;
    image_from_result(&r).await
}

/// Capture once so either provider can use the same image.
async fn prepare_image(ai: &Ai, attachment: &Attachment) -> Result<Image, String> {
    let cfg = ai.cfg();
    let (bytes, label) = match attachment {
        Attachment::Image { data_base64, name } => (decode_b64(data_base64)?, name.clone().unwrap_or_else(|| "user image".into())),
        Attachment::Screen => (capture(ai, "screen").await?, "current screenshot of the PC".into()),
        Attachment::Camera => (capture(ai, "camera").await?, "webcam snapshot from the PC".into()),
    };
    if bytes.len() > 15 * 1024 * 1024 {
        return Err("image too large (max 15 MB)".into());
    }
    let ext = sniff_ext(&bytes);
    let media_type = match ext {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/jpeg",
    };
    let agy_path = if ai.agy.path().is_some() {
        let name = format!("{}.{ext}", uuid::Uuid::new_v4());
        match ai.agy.write_attachment(&cfg, &name, &bytes).await {
            Ok(path) => Some(path),
            Err(_) if cfg.purdue_backup_enabled && ai.runner.purdue.configured() => None,
            Err(e) => return Err(e),
        }
    } else {
        None
    };
    if matches!(attachment, Attachment::Screen | Attachment::Camera) {
        ai.ctx.timeline().info("ai", format!("AI looked at the {}", attachment.kind()));
    }
    Ok(Image { bytes, media_type, label, agy_path })
}

// ---------------------------------------------------------------- chat

#[derive(Debug, Deserialize)]
pub struct ChatReq {
    pub thread_id: Option<String>,
    pub message: String,
    pub model: Option<String>,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    /// Re-answer the thread's last user message: drop the trailing assistant reply(ies) and
    /// don't append a new user message. `message` may be empty (the stored text is used).
    #[serde(default)]
    pub regenerate: bool,
}

/// For regenerate: strip trailing assistant replies and pop the last user message, returning its
/// text (the remaining messages are the history before it).
pub(crate) fn pop_for_regenerate(msgs: &mut Vec<Message>) -> Option<String> {
    while msgs.last().is_some_and(|m| m.role != "user") {
        msgs.pop();
    }
    msgs.pop().map(|m| m.text)
}

/// Live step label + source id of an attachment.
fn attachment_step(a: &Attachment) -> (&'static str, Option<&'static str>) {
    match a {
        Attachment::Screen => ("Capturing your screen", Some("screen")),
        Attachment::Camera => ("Taking a camera frame", Some("camera")),
        Attachment::Image { .. } => ("Attaching your photo", None),
    }
}

/// Send a `step` event and remember its latest state (for the stored message).
async fn step(tx: &Tx, steps: &Mutex<Vec<Value>>, id: usize, label: &str, state: &str) {
    let s = json!({"id": format!("s{id}"), "label": label, "state": state});
    {
        let mut g = steps.lock();
        match g.iter_mut().find(|x| x["id"] == s["id"]) {
            Some(x) => *x = s.clone(),
            None => g.push(s.clone()),
        }
    }
    let _ = tx.send(("step", s)).await;
}

pub async fn chat_job(ai: Arc<Ai>, mut req: ChatReq) -> Result<Job, String> {
    let cfg = ai.cfg();
    let mut regen_user: Option<Message> = None;
    let fresh = req.thread_id.is_none();
    let mut thread = match &req.thread_id {
        Some(id) => ai.threads.get(id).ok_or("thread not found")?,
        None if req.regenerate => return Err("thread_id required to regenerate".into()),
        None => ai.threads.create(&req.message, req.model.clone()),
    };
    if req.regenerate {
        let idx = thread.messages.iter().rposition(|m| m.role == "user").ok_or("nothing to regenerate")?;
        let original = thread.messages[idx].clone();
        let text = pop_for_regenerate(&mut thread.messages).unwrap_or_default();
        if req.message.trim().is_empty() {
            req.message = text;
        }
        regen_user = Some(Message { text: req.message.clone(), ..original });
    }
    if req.message.trim().is_empty() && req.attachments.is_empty() {
        return Err("message required".into());
    }
    let thread_model = req.model.is_none() && thread.model.is_some();
    let model = req.model.clone().or(thread.model.clone()).unwrap_or_else(|| if req.attachments.is_empty() { cfg.chat_model.clone() } else { cfg.vision_model() });
    let route_reason = hints::route_reason(req.model.is_some(), thread_model, !req.attachments.is_empty());

    let mut history = String::new();
    let msgs = &thread.messages;
    let start = msgs.len().saturating_sub(12);
    for m in &msgs[start..] {
        let who = if m.role == "user" { "User" } else { "Assistant" };
        history.push_str(&format!("{who}: {}\n", clip_str(&m.text, 1500)));
    }

    // What the answer will draw on: attachments + the live sources the question is about.
    let hub = ai.ctx.hub();
    let ctx_sources: Vec<&'static hints::Source> = hints::sources_for(&req.message).into_iter().filter(|s| s.topics.iter().any(|t| hub.latest(t).is_some())).collect();
    let mut sources: Vec<String> = Vec::new();
    for a in req.attachments.iter().take(4) {
        if let Some(s) = attachment_step(a).1 {
            if !sources.iter().any(|x| x == s) {
                sources.push(s.into());
            }
        }
    }
    sources.extend(ctx_sources.iter().map(|s| s.id.to_string()));
    let widgets = hints::widgets_for(&req.message);

    let now = ao_core::now_ms();
    thread.messages.push(regen_user.unwrap_or_else(|| Message {
        ts: now,
        attachments: req.attachments.iter().map(|a| a.kind().to_string()).collect(),
        ..Message::new("user", req.message.clone())
    }));
    thread.updated_ms = now;
    ai.threads.save(&thread);
    let thread_id = thread.id.clone();

    let steps: Arc<Mutex<Vec<Value>>> = Arc::default();
    let mut meta = json!({"thread_id": thread_id, "title": thread.title, "sources": sources});
    if let Some(r) = &route_reason {
        meta["route_reason"] = json!(r);
    }

    // Prompt building runs after `meta` so captures/reads show up as live steps.
    let gather = {
        let ai = ai.clone();
        let steps = steps.clone();
        let message = req.message.clone();
        let attachments = req.attachments.clone();
        let labels: Vec<&'static str> = ctx_sources.iter().map(|s| s.label).collect();
        Box::new(move |tx: Tx| -> futures::future::BoxFuture<'static, Result<Input, String>> {
            Box::pin(async move {
                let mut n = 0;
                let mut images = Vec::new();
                for (idx, a) in attachments.iter().take(4).enumerate() {
                    n += 1;
                    let label = attachment_step(a).0;
                    step(&tx, &steps, n, label, "running").await;
                    match prepare_image(&ai, a).await {
                        Ok(image) => {
                            if matches!(a, Attachment::Screen | Attachment::Camera) {
                                let b64 = base64::engine::general_purpose::STANDARD.encode(&image.bytes);
                                let _ = tx
                                    .send((
                                        "attachment",
                                        json!({
                                            "index": idx,
                                            "kind": a.kind(),
                                            "data_url": format!("data:{};base64,{b64}", image.media_type),
                                        }),
                                    ))
                                    .await;
                            }
                            images.push(image);
                        }
                        Err(e) => {
                            step(&tx, &steps, n, label, "error").await;
                            return Err(e);
                        }
                    }
                    step(&tx, &steps, n, label, "done").await;
                }
                let first_ctx = n + 1;
                for label in &labels {
                    n += 1;
                    step(&tx, &steps, n, label, "running").await;
                }
                let digest = digest_text(&ai, &DigestOpts::default());
                for (i, label) in labels.iter().enumerate() {
                    step(&tx, &steps, first_ctx + i, label, "done").await;
                }
                let mut prompt = format!(
                    "Live PC state (JSON):\n{digest}\n\nAvailable AlwaysOn actions (id args — title):\n{}\n\n",
                    context::actions_text(&ai.ctx)
                );
                if let Some(mem) = memory::prompt_section(&ai.memory.list()) {
                    prompt.push_str(&mem);
                    prompt.push('\n');
                }
                if !history.is_empty() {
                    prompt.push_str(&format!("Conversation so far:\n{history}\n"));
                }
                prompt.push_str(hints::META_RULES);
                prompt.push_str("\n\n");
                prompt.push_str(&format!("User: {message}"));
                Ok(Input { text: prompt, images })
            })
        })
    };

    let ai2 = ai.clone();
    let model2 = model.clone();
    let question = req.message.clone();
    Ok(Job {
        spec: TurnSpec { feature: "chat", model, schema: None, input: Input::default(), timeout: None },
        propose: true,
        source: "chat",
        meta,
        gather: Some(gather),
        memory: true,
        on_done: Some(Box::new(move |r: Result<&Finished, &str>| {
            let steps = std::mem::take(&mut *steps.lock());
            let mut extra = serde_json::Map::new();
            if !steps.is_empty() {
                extra.insert("steps".into(), json!(steps));
            }
            let mut done = json!({"thread_id": thread.id, "new_thread": fresh});
            let (text, actions, error) = match r {
                Ok(f) => {
                    let followups = if f.meta.followups.is_empty() { hints::followups_for(&question) } else { f.meta.followups.clone() };
                    let used: Vec<Value> = f.memories_used.iter().map(|(id, text)| json!({"id": id, "text": text})).collect();
                    done["sources"] = json!(sources);
                    done["followups"] = json!(followups);
                    if !sources.is_empty() {
                        extra.insert("sources".into(), json!(sources));
                    }
                    if !followups.is_empty() {
                        extra.insert("followups".into(), json!(followups));
                    }
                    if !widgets.is_empty() {
                        done["widgets"] = json!(widgets);
                        extra.insert("widgets".into(), json!(widgets));
                    }
                    if !used.is_empty() {
                        done["memories_used"] = json!(used);
                        extra.insert("memories_used".into(), json!(used));
                    }
                    if let Some(rr) = &route_reason {
                        done["route_reason"] = json!(rr);
                        extra.insert("route_reason".into(), json!(rr));
                    }
                    (f.text.clone(), f.proposals.iter().map(|p| json!(p)).collect(), None)
                }
                Err(e) => (String::new(), vec![], Some(e.to_string())),
            };
            if error.as_deref() != Some("cancelled") || !text.is_empty() {
                let model = r.ok().map(|f| f.result.model.clone()).unwrap_or(model2);
                thread.messages.push(Message { actions, model: Some(model), error, extra, ..Message::new("assistant", text) });
                thread.updated_ms = ao_core::now_ms();
                ai2.threads.save(&thread);
            }
            Some(done)
        })),
    })
}

// ---------------------------------------------------------------- ask / explain

pub fn ask_prompt(ai: &Ai, topic: &str, question: Option<&str>, data: &Value) -> String {
    let mini = digest_text(ai, &DigestOpts { timeline: 5, max_chars: 2500, topics: Some(&["system", "perf", "miner"]) });
    let q = question.filter(|q| !q.trim().is_empty()).unwrap_or("Explain what this means in plain language, whether anything looks wrong, and what (if anything) I should do.");
    format!(
        "The user tapped \"Explain\" on a card in the app.\nTopic: {topic}\nCard data (JSON): {}\n\nBrief PC context: {mini}\n\nAvailable AlwaysOn actions:\n{}\n\nQuestion: {q}\nKeep it under ~150 words.",
        clip(data, 6000),
        context::actions_text(&ai.ctx)
    )
}

#[derive(Debug, Deserialize)]
pub struct AskReq {
    pub topic: String,
    pub question: Option<String>,
    #[serde(default)]
    pub data: Value,
    pub model: Option<String>,
}

pub async fn ask_job(ai: Arc<Ai>, req: AskReq) -> Result<Job, String> {
    let prompt = ask_prompt(&ai, &req.topic, req.question.as_deref(), &req.data);
    let model = req.model.unwrap_or_else(|| ai.cfg().chat_model);
    Ok(Job { spec: TurnSpec { feature: "ask", model, schema: None, input: prompt.into(), timeout: None }, propose: true, source: "ask", meta: json!({"topic": req.topic}), on_done: None, gather: None, memory: false })
}

// ---------------------------------------------------------------- vision

#[derive(Debug, Deserialize)]
pub struct VisionReq {
    /// `screen | camera | image`
    pub source: String,
    pub prompt: Option<String>,
    pub data_base64: Option<String>,
    pub model: Option<String>,
}

pub async fn vision_job(ai: Arc<Ai>, req: VisionReq) -> Result<Job, String> {
    let att = match req.source.as_str() {
        "screen" => Attachment::Screen,
        "camera" => Attachment::Camera,
        "image" => Attachment::Image { data_base64: req.data_base64.clone().ok_or("data_base64 required for source=image")?, name: None },
        _ => return Err("source must be screen|camera|image".into()),
    };
    let image = prepare_image(&ai, &att).await?;
    let ask = req.prompt.filter(|p| !p.trim().is_empty()).unwrap_or_else(|| "Describe what is visible and point out anything noteworthy (errors, warnings, who/what is there).".into());
    let prompt = format!("Available AlwaysOn actions:\n{}\n\nTask: {ask}", context::actions_text(&ai.ctx));
    let model = req.model.unwrap_or_else(|| ai.cfg().vision_model());
    Ok(Job { spec: TurnSpec { feature: "vision", model, schema: None, input: Input { text: prompt, images: vec![image] }, timeout: None }, propose: true, source: "vision", meta: json!({"source": req.source}), on_done: None, gather: None, memory: false })
}

// ---------------------------------------------------------------- timeline digest

#[derive(Debug, Deserialize, Default)]
pub struct SummarizeReq {
    pub hours: Option<u32>,
    pub model: Option<String>,
}

pub async fn summarize_job(ai: Arc<Ai>, req: SummarizeReq) -> Result<Job, String> {
    let hours = req.hours.unwrap_or(24).clamp(1, 24 * 7);
    let since = ao_core::now_ms() - hours as i64 * 3_600_000;
    let tl = context::timeline(&ai.ctx, 300, Some(since));
    if tl.is_empty() {
        return Err(format!("nothing happened in the last {hours} h"));
    }
    let tl_text = clip(&json!(tl), 9000);
    let prompt = format!(
        "Activity timeline of the PC for the last {hours} hours (oldest first; t = time ago):\n{tl_text}\n\nWrite a short daily digest: 1-sentence overview, then grouped bullets (mining, updates, security/access like camera/screen/pairing, errors/warnings, other). Highlight anything that needs attention."
    );
    let model = req.model.unwrap_or_else(|| ai.cfg().fast_model);
    Ok(Job { spec: TurnSpec { feature: "summarize", model, schema: None, input: prompt.into(), timeout: None }, propose: false, source: "summarize", meta: json!({"hours": hours, "entries": tl.len()}), on_done: None, gather: None, memory: false })
}

// ---------------------------------------------------------------- process insight

#[derive(Debug, Deserialize)]
pub struct ProcessReq {
    pub pid: u32,
    pub name: Option<String>,
    pub model: Option<String>,
}

async fn process_info(ai: &Ai, pid: u32) -> Value {
    // 1) hub `processes` topic if a module publishes it
    if let Some(p) = ai.ctx.hub().latest("processes") {
        let list = p.get("processes").or(p.get("list")).cloned().unwrap_or((*p).clone());
        if let Some(found) = list.as_array().and_then(|a| a.iter().find(|x| x.get("pid").and_then(Value::as_u64) == Some(pid as u64))) {
            return found.clone();
        }
    }
    // 2) ask the OS
    let t = Duration::from_secs(10);
    if cfg!(windows) {
        let script = format!(
            "$p=Get-CimInstance Win32_Process -Filter 'ProcessId={pid}'; if($p){{$g=Get-Process -Id {pid} -ErrorAction SilentlyContinue; $par=Get-CimInstance Win32_Process -Filter \"ProcessId=$($p.ParentProcessId)\"; [pscustomobject]@{{name=$p.Name;path=$p.ExecutablePath;cmdline=$p.CommandLine;parent=$par.Name;parent_pid=$p.ParentProcessId;cpu_s=$g.CPU;ws_mb=[math]::Round($g.WorkingSet64/1MB);company=$g.Company;description=$g.Description;started=$g.StartTime}} | ConvertTo-Json -Compress}}"
        );
        let out = cmd::powershell(&script, t).await;
        serde_json::from_str(out.stdout.trim()).unwrap_or(json!({"pid": pid, "error": "process not found"}))
    } else {
        let pid_s = pid.to_string();
        let out = cmd::run("ps", &["-o", "pid=,ppid=,user=,%cpu=,%mem=,etime=,comm=", "-p", &pid_s], t).await;
        let line = out.stdout.trim().to_string();
        if line.is_empty() {
            return json!({"pid": pid, "error": "process not found"});
        }
        let args = cmd::run("ps", &["-o", "args=", "-p", &pid_s], t).await;
        let f: Vec<&str> = line.split_whitespace().collect();
        let ppid = f.get(1).copied().unwrap_or("");
        let parent = cmd::run("ps", &["-o", "comm=", "-p", ppid], t).await;
        json!({
            "pid": pid, "ppid": ppid, "user": f.get(2), "cpu_pct": f.get(3), "mem_pct": f.get(4), "elapsed": f.get(5), "name": f.get(6),
            "cmdline": clip_str(args.stdout.trim(), 400), "parent": parent.stdout.trim(),
        })
    }
}

pub async fn process_job(ai: Arc<Ai>, req: ProcessReq) -> Result<Job, String> {
    let info = process_info(&ai, req.pid).await;
    let mini = digest_text(&ai, &DigestOpts { timeline: 0, max_chars: 1500, topics: Some(&["system"]) });
    let prompt = format!(
        "Process on the user's PC (pid {}{}):\n{}\n\nSystem: {mini}\n\nAvailable AlwaysOn actions:\n{}\n\nExplain: what is this process (vendor/purpose), is it expected, is its resource use normal, is it safe to kill (what breaks), and could it be malware (only if there are real signs). End with a one-line verdict. If killing is reasonable, propose the kill action.",
        req.pid,
        req.name.as_deref().map(|n| format!(", {n}")).unwrap_or_default(),
        clip(&info, 3000),
        context::actions_text(&ai.ctx)
    );
    let model = req.model.unwrap_or_else(|| ai.cfg().chat_model);
    Ok(Job { spec: TurnSpec { feature: "process", model, schema: None, input: prompt.into(), timeout: None }, propose: true, source: "process-insight", meta: json!({"pid": req.pid, "info": info}), on_done: None, gather: None, memory: false })
}

// ---------------------------------------------------------------- log doctor

#[derive(Debug, Deserialize)]
pub struct LogReq {
    pub source: String,
    pub lines: Value,
    pub model: Option<String>,
}

pub async fn log_job(ai: Arc<Ai>, req: LogReq) -> Result<Job, String> {
    let text = match &req.lines {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().map(|l| l.as_str().map(str::to_string).unwrap_or_else(|| l.to_string())).collect::<Vec<_>>().join("\n"),
        _ => return Err("lines must be a string or array of strings".into()),
    };
    let lines: Vec<&str> = text.lines().collect();
    let tail = lines[lines.len().saturating_sub(150)..].join("\n");
    let tail = if tail.len() > 9000 {
        let mut c = tail.len() - 9000;
        while !tail.is_char_boundary(c) {
            c += 1;
        }
        tail[c..].to_string()
    } else {
        tail
    };
    let mini = digest_text(&ai, &DigestOpts { timeline: 8, max_chars: 2000, topics: Some(&["system", "miner", "packages"]) });
    let prompt = format!(
        "Log output from `{}` on the user's PC (last {} lines):\n```\n{tail}\n```\n\nContext: {mini}\n\nAvailable AlwaysOn actions:\n{}\n\nDiagnose: what failed (quote the key line), most likely root cause, and concrete fix steps (commands the user can run themselves are fine to show, but you cannot run them). Propose actions only if one directly fixes it.",
        req.source,
        lines.len().min(150),
        context::actions_text(&ai.ctx)
    );
    let model = req.model.unwrap_or_else(|| ai.cfg().chat_model);
    Ok(Job { spec: TurnSpec { feature: "log-doctor", model, schema: None, input: prompt.into(), timeout: None }, propose: true, source: "log-doctor", meta: json!({"source": req.source}), on_done: None, gather: None, memory: false })
}

// ---------------------------------------------------------------- chat titles

/// Transcript excerpt used to title a chat: first 6 non-empty messages, each clipped.
pub fn title_excerpt(msgs: &[Message]) -> String {
    msgs.iter()
        .filter(|m| !m.text.trim().is_empty())
        .take(6)
        .map(|m| format!("{}: {}", if m.role == "user" { "User" } else { "Assistant" }, clip_str(m.text.trim(), 400)))
        .collect::<Vec<_>>()
        .join("\n")
}

/// `POST /ai/threads/{id}/title` → `{title, model}`; the title is saved on the thread.
pub async fn thread_title(ai: Arc<Ai>, t: crate::threads::Thread) -> Result<Value, ApiError> {
    let prompt = format!(
        "Chat between a user and their PC assistant:\n{}\n\nGive this chat a short title (3-6 words, Title Case not required) that says what it is about. Reply with only the title — no quotes, no punctuation at the end, no tools.",
        title_excerpt(&t.messages)
    );
    let model = ai.cfg().fast_model;
    let r = ai.generate("title", model, prompt, None).await.map_err(ApiError::internal)?;
    let title = hints::clean_title(&r.text).ok_or_else(|| ApiError::internal("the model returned no title"))?;
    ai.threads.set_title_quiet(&t.id, &title);
    Ok(json!({"title": title, "model": r.model}))
}

// ---------------------------------------------------------------- explain a timeline event

#[derive(Debug, Deserialize, Default)]
pub struct ExplainEventReq {
    /// Timeline entry id (looked up server-side).
    #[serde(default)]
    pub id: Option<Value>,
    /// The entry as the app shows it (`{id, ts, source, level, title, detail}`); used when the
    /// id is no longer in the server's timeline.
    #[serde(default)]
    pub event: Option<Value>,
    /// Neighbouring entries the app has (used only if the server has none).
    #[serde(default)]
    pub around: Option<Vec<Value>>,
    /// Live state snapshot from the app (optional; the server adds its own digest).
    #[serde(default)]
    pub system: Option<Value>,
    /// ± window for neighbouring entries (default 10 min, max 2 h).
    #[serde(default)]
    pub window_ms: Option<i64>,
    #[serde(default)]
    pub model: Option<String>,
}

fn id_str(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// Find the entry by id, else by exact `ts` (+ same title when given).
pub fn find_event<'a>(entries: &'a [Value], id: Option<&str>, ts: Option<i64>, title: Option<&str>) -> Option<&'a Value> {
    if let Some(id) = id {
        if let Some(e) = entries.iter().find(|e| e.get("id").and_then(id_str).as_deref() == Some(id)) {
            return Some(e);
        }
    }
    let ts = ts?;
    entries.iter().find(|e| e.get("ts").and_then(Value::as_i64) == Some(ts) && title.is_none_or(|t| e.get("title").and_then(Value::as_str) == Some(t)))
}

/// Entries within ±`window_ms` of `ts` (excluding the event itself), closest first, at most `max`,
/// returned oldest first.
pub fn around_event(entries: &[Value], ts: i64, window_ms: i64, skip_id: Option<&str>, max: usize) -> Vec<Value> {
    let mut near: Vec<&Value> = entries
        .iter()
        .filter(|e| e.get("ts").and_then(Value::as_i64).is_some_and(|t| (t - ts).abs() <= window_ms))
        .filter(|e| skip_id.is_none() || e.get("id").and_then(id_str).as_deref() != skip_id)
        .collect();
    near.sort_by_key(|e| (e.get("ts").and_then(Value::as_i64).unwrap_or(0) - ts).abs());
    near.truncate(max);
    near.sort_by_key(|e| e.get("ts").and_then(Value::as_i64).unwrap_or(0));
    near.into_iter().cloned().collect()
}

/// One line per entry with its offset from the event: `[-3 min] miner warn: Thermal throttle — detail`.
pub fn around_lines(around: &[Value], ts: i64) -> String {
    around
        .iter()
        .map(|e| {
            let t = e.get("ts").and_then(Value::as_i64).unwrap_or(ts);
            let mins = (t - ts) as f64 / 60_000.0;
            let off = if mins.abs() < 1.0 { "same minute".to_string() } else { format!("{:+.0} min", mins) };
            let detail = e.get("detail").and_then(Value::as_str).map(|d| format!(" — {}", clip_str(d, 160))).unwrap_or_default();
            format!(
                "[{off}] {} {}: {}{detail}",
                e.get("source").and_then(Value::as_str).unwrap_or("?"),
                e.get("level").and_then(Value::as_str).unwrap_or("info"),
                clip_str(e.get("title").and_then(Value::as_str).unwrap_or(""), 160)
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub async fn explain_event_job(ai: Arc<Ai>, req: ExplainEventReq) -> Result<Job, String> {
    let entries: Vec<Value> = ai.ctx.timeline().recent(2000).into_iter().filter_map(|e| serde_json::to_value(e).ok()).collect();
    let body_ev = req.event.clone().filter(Value::is_object);
    let id = req.id.as_ref().and_then(id_str).or_else(|| body_ev.as_ref().and_then(|e| e.get("id")).and_then(id_str));
    let ts = body_ev.as_ref().and_then(|e| e.get("ts")).and_then(Value::as_i64);
    let title = body_ev.as_ref().and_then(|e| e.get("title")).and_then(Value::as_str);
    let found = find_event(&entries, id.as_deref(), ts, title).cloned();
    let from_server = found.is_some();
    let event = found.or(body_ev).ok_or_else(|| "that event is no longer in the timeline".to_string())?;
    let ev_ts = event.get("ts").and_then(Value::as_i64).unwrap_or_else(ao_core::now_ms);
    let ev_id = event.get("id").and_then(id_str);
    let window = req.window_ms.unwrap_or(600_000).clamp(60_000, 7_200_000);
    let mut around = around_event(&entries, ev_ts, window, ev_id.as_deref(), 20);
    if around.is_empty() {
        around = around_event(&req.around.clone().unwrap_or_default(), ev_ts, window, ev_id.as_deref(), 20);
    }
    let age_min = (ao_core::now_ms() - ev_ts).max(0) / 60_000;
    let mini = digest_text(&ai, &DigestOpts { timeline: 0, max_chars: 2500, topics: Some(&["system", "sensors", "miner", "perf", "packages"]) });
    let app_state = req.system.as_ref().filter(|v| !v.is_null()).map(|v| format!("\nState the app showed: {}", clip(v, 1200))).unwrap_or_default();
    let mut ev_view = event.clone();
    if let Some(o) = ev_view.as_object_mut() {
        o.remove("acked");
    }
    let prompt = format!(
        "The user tapped this entry in their PC's activity timeline (it happened {age_min} min ago):\n{}\n\nOther entries within ±{} min (offset from the event):\n{}\n\nCurrent state: {mini}{app_state}\n\nAvailable AlwaysOn actions:\n{}\n\nExplain in plain words, under 150 words: what happened, the most likely cause (connect it to the nearby entries when they plausibly relate — say when they don't), whether it matters, and what to do (\"nothing\" is a fine answer). Propose an action only if one directly helps.",
        clip(&ev_view, 1500),
        window / 60_000,
        if around.is_empty() { "(none)".to_string() } else { around_lines(&around, ev_ts) },
        context::actions_text(&ai.ctx)
    );
    let model = req.model.unwrap_or_else(|| ai.cfg().chat_model);
    Ok(Job {
        spec: TurnSpec { feature: "explain-event", model, schema: None, input: prompt.into(), timeout: None },
        propose: true,
        source: "explain-event",
        meta: json!({"event_id": ev_id, "found": from_server, "around": around.len()}),
        on_done: None,
        gather: None,
        memory: false,
    })
}

// ---------------------------------------------------------------- command bar

#[derive(Debug, Deserialize)]
pub struct CommandReq {
    pub text: String,
    #[serde(default)]
    pub execute: bool,
    pub model: Option<String>,
}

pub async fn command(ai: Arc<Ai>, req: CommandReq) -> Result<Value, ApiError> {
    if req.text.trim().is_empty() {
        return Err(ApiError::bad("text required"));
    }
    let digest = digest_text(&ai, &DigestOpts { timeline: 6, max_chars: 4500, topics: None });
    let prompt = format!(
        "Live PC state (JSON): {digest}\n\nAvailable AlwaysOn actions (id args — title):\n{}\n\nThe user typed into the command bar: \"{}\"\n\nRespond as JSON: `reply` = 1-2 short sentences (answer questions from the state; for commands say what will happen; actions marked dangerous only run after the user confirms, so say they are ready to confirm), `actions` = the AlwaysOn actions that fulfil the command (empty for pure questions). Use exact action ids and args.",
        context::actions_text(&ai.ctx),
        req.text
    );
    let model = req.model.clone().unwrap_or_else(|| ai.cfg().fast_model);
    let r = ai.generate("command", model, prompt, Some(prompts::COMMAND_SCHEMA)).await.map_err(ApiError::internal)?;
    let v = r.structured.clone().or_else(|| extract_json(&r.text)).unwrap_or_else(|| json!({"reply": r.text, "actions": []}));
    let reply = v.get("reply").and_then(Value::as_str).unwrap_or("").to_string();
    let items: Vec<Proposed> = v
        .get("actions")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|x| {
                    Some(Proposed {
                        action: x.get("action")?.as_str()?.to_string(),
                        args: match x.get("args") {
                            Some(Value::String(s)) => serde_json::from_str(s).unwrap_or(json!({})),
                            Some(a) if a.is_object() => a.clone(),
                            _ => json!({}),
                        },
                        reason: x.get("reason").and_then(Value::as_str).unwrap_or("").to_string(),
                        effect: None,
                        expect: None,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let proposals = ai.proposals.create(&ai.ctx, "command", items);
    let mut pending: Vec<Proposal> = Vec::new();
    let mut executed: Vec<Proposal> = Vec::new();
    for p in proposals {
        if req.execute && !p.dangerous {
            match ai.proposals.execute(&ai.ctx, &p.proposal_id).await {
                Ok(done) => executed.push(done),
                Err(e) => {
                    let mut f = p.clone();
                    f.status = "failed".into();
                    f.error = Some(e.to_string());
                    executed.push(f);
                }
            }
        } else {
            pending.push(p);
        }
    }
    Ok(json!({
        "reply": reply,
        "actions": pending,
        "executed": executed,
        "model": r.model,
        "latency_ms": r.latency_ms,
        "warm": r.warm,
    }))
}

// ---------------------------------------------------------------- fan curves

const FAN_ACTION: &str = "perf.set_fan_curve";

/// Validate/repair an 8-point curve: `[[temp_c, pct], …]` or `[{temp, pct}, …]`.
pub fn validate_curve(v: &Value) -> Result<Vec<[u32; 2]>, String> {
    let arr = v.as_array().ok_or("curve must be an array")?;
    let mut pts: Vec<[u32; 2]> = arr
        .iter()
        .filter_map(|p| {
            let (t, f) = match p {
                Value::Array(a) if a.len() >= 2 => (a[0].as_f64()?, a[1].as_f64()?),
                Value::Object(o) => (o.get("temp").or(o.get("temp_c")).and_then(Value::as_f64)?, o.get("pct").or(o.get("fan")).or(o.get("duty")).and_then(Value::as_f64)?),
                _ => return None,
            };
            Some([t.round().clamp(20.0, 110.0) as u32, f.round().clamp(0.0, 100.0) as u32])
        })
        .collect();
    if pts.len() != 8 {
        return Err(format!("curve needs exactly 8 points, got {}", pts.len()));
    }
    pts.sort_by_key(|p| p[0]);
    for i in 1..8 {
        if pts[i][0] <= pts[i - 1][0] {
            pts[i][0] = pts[i - 1][0] + 1;
        }
        if pts[i][1] < pts[i - 1][1] {
            pts[i][1] = pts[i - 1][1];
        }
    }
    if pts[7][0] > 110 {
        return Err("temperatures out of range".into());
    }
    if pts[7][1] < 60 {
        return Err("unsafe curve: fans must reach at least 60% at the top temperature".into());
    }
    Ok(pts)
}

#[derive(Debug, Deserialize)]
pub struct FanReq {
    pub goal: String,
    pub model: Option<String>,
    /// Answer as SSE (`status` → `delta`* → `curves` → `notes` → `done`) instead of JSON.
    #[serde(default)]
    pub stream: bool,
}

fn fan_prompt(ai: &Ai, goal: &str) -> String {
    let digest = digest_text(ai, &DigestOpts { timeline: 0, max_chars: 3000, topics: Some(&["system", "sensors", "perf", "miner"]) });
    let spec = ai.ctx.actions().spec(FAN_ACTION);
    format!(
        "Design fan curves for this laptop. Goal: \"{goal}\"\nCurrent state: {digest}\n{}\n\nFirst explain your design to the user in two short paragraphs of plain Markdown (what you saw in the current temperatures and load, how the curve behaves, what to expect — bold the key numbers). Then end with exactly one fenced block with language `curves` (the app hides it):\n```curves\n{{\"cpu\": [[temp_c, fan_pct] x 8], \"gpu\": [[temp_c, fan_pct] x 8], \"notes\": [{{\"fan\": \"cpu\"|\"gpu\", \"temp\": temp_c, \"pct\": fan_pct, \"text\": \"why this point matters, under 70 chars\"}}]}}\n```\nExactly 8 points per curve, temperatures strictly increasing (30-100 °C), fan % non-decreasing 0-100, and at least 80% at >= 90 °C for safety. 1-2 notes pointing at points on the curves. No actions block.",
        spec.as_ref().map(|s| format!("The apply action is {} with args {}.", s.id, s.args)).unwrap_or_default()
    )
}

/// Keep up to 2 well-formed notes `{fan: cpu|gpu, temp, pct, text}`.
pub fn validate_notes(v: &Value) -> Vec<Value> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|n| {
                    let fan = n.get("fan").and_then(Value::as_str).filter(|f| matches!(*f, "cpu" | "gpu"))?;
                    let temp = n.get("temp").and_then(Value::as_f64)?.round().clamp(20.0, 110.0) as u32;
                    let pct = n.get("pct").and_then(Value::as_f64)?.round().clamp(0.0, 100.0) as u32;
                    let text = n.get("text").and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty())?;
                    Some(json!({"fan": fan, "temp": temp, "pct": pct, "text": clip_str(text, 90)}))
                })
                .take(2)
                .collect()
        })
        .unwrap_or_default()
}

/// Model output → `(explanation, curves {cpu, gpu}, notes)`. Accepts the ```curves block (or any
/// JSON block / bare JSON with an `explanation` field, the older format).
pub fn parse_fan_output(text: &str) -> Result<(String, Value, Vec<Value>), String> {
    let fence = crate::protocol::fences(text).into_iter().find(|(lang, body, _, _)| matches!(lang.as_str(), "curves" | "json" | "") && body.contains("cpu"));
    let (v, prose) = match fence {
        Some((_, body, start, end)) => (extract_json(body), format!("{}{}", &text[..start], &text[end..])),
        None => (extract_json(text), String::new()),
    };
    let v = v.ok_or("model returned no curves")?;
    let cpu = validate_curve(v.get("cpu").unwrap_or(&Value::Null)).map_err(|e| format!("cpu curve: {e}"))?;
    let gpu = validate_curve(v.get("gpu").unwrap_or(&Value::Null)).map_err(|e| format!("gpu curve: {e}"))?;
    let mut explanation = prose.trim().to_string();
    if explanation.is_empty() {
        explanation = v.get("explanation").and_then(Value::as_str).unwrap_or("").trim().to_string();
    }
    Ok((explanation, json!({"cpu": cpu, "gpu": gpu}), validate_notes(v.get("notes").unwrap_or(&Value::Null))))
}

fn fan_proposal(ai: &Ai, curves: &Value, goal: &str) -> Option<Proposal> {
    ai.ctx.actions().spec(FAN_ACTION)?;
    ai.proposals.create(&ai.ctx, "fan-curve", vec![Proposed::new(FAN_ACTION, curves.clone(), format!("AI fan curve for: {goal}"))]).into_iter().next()
}

pub async fn fan_curve(ai: Arc<Ai>, req: FanReq) -> Result<Value, ApiError> {
    let prompt = fan_prompt(&ai, &req.goal);
    let model = req.model.unwrap_or_else(|| ai.cfg().chat_model);
    let r = ai.generate("fan-curve", model, prompt, None).await.map_err(ApiError::internal)?;
    let (explanation, curves, notes) = parse_fan_output(&r.text).map_err(ApiError::internal)?;
    let proposal = fan_proposal(&ai, &curves, &req.goal);
    Ok(json!({"curves": curves, "explanation": explanation, "notes": notes, "proposal": proposal, "model": r.model, "latency_ms": r.latency_ms}))
}

/// Streaming variant: `status` events while gathering, the explanation as `delta`s (the
/// ```curves block is hidden), then `curves` + `notes` events and `done` with the JSON body.
pub async fn fan_curve_job(ai: Arc<Ai>, req: FanReq) -> Result<Job, String> {
    let model = req.model.clone().unwrap_or_else(|| ai.cfg().chat_model);
    let goal = req.goal.clone();
    let a = ai.clone();
    let gather: crate::sse::Gather = Box::new(move |tx: Tx| {
        Box::pin(async move {
            let _ = tx.send(("status", json!({"text": "Reading current temperatures and load…"}))).await;
            let prompt = fan_prompt(&a, &goal);
            let _ = tx.send(("status", json!({"text": "Shaping the CPU and GPU curves…"}))).await;
            Ok(prompt.into())
        })
    });
    let a = ai.clone();
    let goal = req.goal.clone();
    let tx_slot: Arc<Mutex<Option<Tx>>> = Arc::new(Mutex::new(None));
    let slot = tx_slot.clone();
    let on_done: crate::sse::OnDone = Box::new(move |res| {
        let fin = res.ok()?;
        let tx = slot.lock().take();
        match parse_fan_output(&fin.result.text) {
            Ok((explanation, curves, notes)) => {
                if let Some(tx) = &tx {
                    let _ = tx.try_send(("curves", curves.clone()));
                    let _ = tx.try_send(("notes", json!(notes)));
                }
                let proposal = fan_proposal(&a, &curves, &goal);
                Some(json!({"text": explanation, "curves": curves, "explanation": explanation, "notes": notes, "proposal": proposal}))
            }
            Err(e) => {
                if let Some(tx) = &tx {
                    let _ = tx.try_send(("error", json!({"error": e})));
                }
                Some(json!({"curves": null, "error": e}))
            }
        }
    });
    // the gather closure is the only place we receive the stream's sender; keep a copy for on_done
    let gather: crate::sse::Gather = Box::new(move |tx: Tx| {
        *tx_slot.lock() = Some(tx.clone());
        gather(tx)
    });
    Ok(Job {
        spec: TurnSpec { feature: "fan-curve", model, schema: None, input: Input::default(), timeout: None },
        propose: false,
        source: "fan-curve",
        meta: json!({"goal": req.goal}),
        on_done: Some(on_done),
        gather: Some(gather),
        memory: false,
    })
}

// ---------------------------------------------------------------- automations

/// Documented automation draft schema (docs/AI.md); ao-extras' automation engine consumes it.
const AUTOMATION_SCHEMA: &str = r#"{"name": string, "enabled": bool, "trigger": {"kind": "schedule"|"topic"|"event", "cron"?: "m h dom mon dow", "topic"?: hub topic, "condition"?: {"path": "dot.path in topic data", "op": ">"|"<"|">="|"<="|"=="|"!="|"contains", "value": any, "for_s"?: seconds condition must hold}}, "conditions"?: [same shape as condition, with "topic"], "actions": [{"action": id, "args": {}}], "cooldown_s": number, "notify": bool}"#;
const AUTOMATION_ACTIONS: &[&str] = &["automations.create", "automation.create", "automations.add"];

#[derive(Debug, Deserialize)]
pub struct AutomationReq {
    #[serde(default)]
    pub workflow: bool,
    pub text: String,
    pub model: Option<String>,
}

pub async fn automation(ai: Arc<Ai>, req: AutomationReq) -> Result<Value, ApiError> {
    let snap = ai.ctx.hub().snapshot();
    let mut topics: Vec<String> = snap
        .iter()
        .map(|(k, v)| {
            let keys: Vec<String> = v.as_object().map(|o| o.keys().take(14).cloned().collect()).unwrap_or_default();
            format!("{k}: {{{}}}", keys.join(","))
        })
        .collect();
    topics.sort();
    if req.workflow {
        let prompt = format!(
            "Translate the request to one AlwaysOn workflow. Output JSON only: {{\"source\":\"lines of code\",\"warnings\":[]}}. If impossible, return empty source and explain in warnings. Prefer registered actions over API commands. Never invent IDs, arguments or targets. Do not create other automations. Devices are selected separately. Local date: {}.\n{}\nHub fields:\n{}\nActions:\n{}\nAvailable API commands (replace placeholders):\n{}\nUser request: {}",
            chrono::Local::now().date_naive(), ao_core::workflow::GUIDE, topics.join("\n"),
            context::actions_text(&ai.ctx), ao_core::workflow::OPERATIONS.join("\n"), req.text
        );
        let model = req.model.unwrap_or_else(|| ai.cfg().chat_model);
        let result = ai.generate("automation", model, prompt, None).await.map_err(ApiError::internal)?;
        let draft = extract_json(&result.text).ok_or_else(|| ApiError::internal("No workflow returned"))?;
        let source = draft["source"].as_str().ok_or_else(|| ApiError::internal("Missing workflow source"))?;
        return Ok(json!({"source":source,"warnings":draft["warnings"],"model":result.model}));
    }
    let prompt = format!(
        "Draft an AlwaysOn automation from this request: \"{}\"\n\nSchema: {AUTOMATION_SCHEMA}\n\nHub topics (top-level keys): \n{}\n\nAvailable actions:\n{}\n\nReturn ONLY JSON: {{\"automation\": <draft>, \"explanation\": \"1-2 sentences\", \"warnings\": [strings]}}. Use only listed topics/actions; dangerous actions are allowed but add a warning.",
        req.text,
        topics.join("\n"),
        context::actions_text(&ai.ctx)
    );
    let model = req.model.unwrap_or_else(|| ai.cfg().chat_model);
    let r = ai.generate("automation", model, prompt, None).await.map_err(ApiError::internal)?;
    let v = extract_json(&r.text).ok_or_else(|| ApiError::internal("model returned no JSON"))?;
    let mut draft = v.get("automation").cloned().unwrap_or(v.clone());
    let mut warnings: Vec<Value> = v.get("warnings").and_then(Value::as_array).cloned().unwrap_or_default();
    // validate actions
    if let Some(acts) = draft.get_mut("actions").and_then(Value::as_array_mut) {
        acts.retain(|a| {
            let id = a.get("action").and_then(Value::as_str).unwrap_or("");
            match ai.ctx.actions().spec(id) {
                Some(s) => {
                    if s.dangerous {
                        warnings.push(json!(format!("{id} is a dangerous action")));
                    }
                    true
                }
                None => {
                    warnings.push(json!(format!("removed unknown action {id}")));
                    false
                }
            }
        });
    } else {
        return Err(ApiError::internal("draft has no actions"));
    }
    if draft.get("cooldown_s").is_none() {
        draft["cooldown_s"] = json!(300);
    }
    if draft.get("enabled").is_none() {
        draft["enabled"] = json!(false);
    }
    let proposal = AUTOMATION_ACTIONS
        .iter()
        .find(|id| ai.ctx.actions().spec(id).is_some())
        .and_then(|id| ai.proposals.create(&ai.ctx, "automation", vec![Proposed::new(id.to_string(), draft.clone(), req.text.clone())]).into_iter().next());
    Ok(json!({
        "automation": draft,
        "explanation": v.get("explanation").and_then(Value::as_str).unwrap_or(""),
        "warnings": warnings,
        "proposal": proposal,
        "model": r.model,
        "latency_ms": r.latency_ms,
    }))
}

// ---------------------------------------------------------------- shortcut drafts

const SHORTCUT_SCHEMA: &str = r##"{"name": short string, "icon": lucide icon name (e.g. "moon", "gamepad-2", "film"), "color": "#rrggbb", "actions": [{"action": id, "args": {}, "delay_s"?: number, "continue_on_error"?: bool}]}"##;
const SHORTCUT_ACTIONS: &[&str] = &["shortcuts.create", "shortcut.create"];

pub type ShortcutReq = AutomationReq;

/// Draft a one-tap shortcut (name, icon, colour, ordered actions) from a description.
pub async fn shortcut(ai: Arc<Ai>, req: ShortcutReq) -> Result<Value, ApiError> {
    let prompt = format!(
        "Draft an AlwaysOn one-tap shortcut (runs only when the user taps it, so it has no trigger) from this request: \"{}\"\n\nSchema: {SHORTCUT_SCHEMA}\n\nAvailable actions:\n{}\n\nReturn ONLY JSON: {{\"shortcut\": <draft>, \"explanation\": \"1-2 sentences\", \"warnings\": [strings]}}. Use only listed actions, in the order they should run; dangerous actions are allowed but add a warning.",
        req.text,
        context::actions_text(&ai.ctx)
    );
    let model = req.model.unwrap_or_else(|| ai.cfg().chat_model);
    let r = ai.generate("shortcut", model, prompt, None).await.map_err(ApiError::internal)?;
    let v = extract_json(&r.text).ok_or_else(|| ApiError::internal("model returned no JSON"))?;
    let mut draft = v.get("shortcut").cloned().unwrap_or(v.clone());
    let mut warnings: Vec<Value> = v.get("warnings").and_then(Value::as_array).cloned().unwrap_or_default();
    let Some(acts) = draft.get_mut("actions").and_then(Value::as_array_mut) else {
        return Err(ApiError::internal("draft has no actions"));
    };
    let mut dangerous = false;
    acts.retain(|a| {
        let id = a.get("action").and_then(Value::as_str).unwrap_or("");
        match ai.ctx.actions().spec(id) {
            Some(s) => {
                if s.dangerous {
                    dangerous = true;
                    warnings.push(json!(format!("{id} is a protected action; running the shortcut will ask first")));
                }
                true
            }
            None => {
                warnings.push(json!(format!("removed unknown action {id}")));
                false
            }
        }
    });
    if acts.is_empty() {
        return Err(ApiError::internal("none of the drafted actions exist"));
    }
    if draft.get("name").and_then(Value::as_str).is_none_or(|n| n.trim().is_empty()) {
        draft["name"] = json!(req.text.chars().take(40).collect::<String>());
    }
    draft["dangerous"] = json!(dangerous);
    let proposal = SHORTCUT_ACTIONS
        .iter()
        .find(|id| ai.ctx.actions().spec(id).is_some())
        .and_then(|id| ai.proposals.create(&ai.ctx, "shortcut", vec![Proposed::new(id.to_string(), draft.clone(), req.text.clone())]).into_iter().next());
    Ok(json!({
        "shortcut": draft,
        "explanation": v.get("explanation").and_then(Value::as_str).unwrap_or(""),
        "warnings": warnings,
        "proposal": proposal,
        "model": r.model,
        "latency_ms": r.latency_ms,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn curves() {
        let c = validate_curve(&json!([[30, 0], [40, 10], [50, 20], [60, 30], [70, 45], [80, 60], [90, 85], [100, 100]])).unwrap();
        assert_eq!(c[7], [100, 100]);
        let c = validate_curve(&json!([{"temp": 50, "pct": 30}, {"temp": 40, "pct": 40}, [60, 20], [70, 50], [80, 60], [85, 70], [90, 90], [95, 100]])).unwrap();
        assert!(c.windows(2).all(|w| w[0][0] < w[1][0] && w[0][1] <= w[1][1]));
        assert!(validate_curve(&json!([[30, 0]])).is_err());
    }

    #[test]
    fn explain_lookup_and_window() {
        let e = |id: &str, ts: i64, title: &str| json!({"id": id, "ts": ts, "source": "miner", "level": "warn", "title": title});
        let list = vec![e("a", 1_000_000, "Started"), e("b", 1_300_000, "Thermal throttle"), e("c", 1_320_000, "Fan up"), e("d", 9_000_000, "Later")];
        assert_eq!(find_event(&list, Some("b"), None, None).unwrap()["title"], "Thermal throttle");
        assert_eq!(find_event(&list, Some("zz"), Some(1_320_000), Some("Fan up")).unwrap()["id"], "c");
        assert!(find_event(&list, Some("zz"), Some(1_320_000), Some("Other")).is_none());
        let near = around_event(&list, 1_300_000, 600_000, Some("b"), 20);
        assert_eq!(near.iter().map(|v| v["id"].as_str().unwrap()).collect::<Vec<_>>(), vec!["a", "c"]);
        let one = around_event(&list, 1_300_000, 600_000, Some("b"), 1);
        assert_eq!(one[0]["id"], "c");
        let lines = around_lines(&near, 1_300_000);
        assert!(lines.starts_with("[-5 min] miner warn: Started"), "{lines}");
        assert!(lines.contains("[same minute] miner warn: Fan up"));
    }

    #[test]
    fn title_excerpt_clips() {
        let msgs = vec![Message::new("user", "why is it hot"), Message::new("assistant", "x".repeat(900)), Message::new("user", " ")];
        let t = title_excerpt(&msgs);
        assert!(t.starts_with("User: why is it hot\nAssistant: x"));
        assert!(t.len() < 500);
    }

    #[test]
    fn fan_output_parses() {
        let text = "I saw **72°**.\n\nQuiet below 60°.\n```curves\n{\"cpu\": [[30,0],[45,5],[55,15],[62,25],[70,40],[78,55],[85,70],[92,85]], \"gpu\": [[30,0],[45,5],[55,15],[62,25],[70,40],[78,55],[85,70],[92,85]], \"notes\": [{\"fan\":\"cpu\",\"temp\":55,\"pct\":15,\"text\":\"quiet\"},{\"fan\":\"x\",\"temp\":1,\"pct\":1,\"text\":\"bad\"}]}\n```";
        let (ex, curves, notes) = parse_fan_output(text).unwrap();
        assert_eq!(ex, "I saw **72°**.\n\nQuiet below 60°.");
        assert_eq!(curves["cpu"].as_array().unwrap().len(), 8);
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0]["fan"], "cpu");
        // legacy JSON-only format
        let legacy = r#"{"cpu": [[30,0],[45,5],[55,15],[62,25],[70,40],[78,55],[85,70],[92,85]], "gpu": [[30,0],[45,5],[55,15],[62,25],[70,40],[78,55],[85,70],[92,85]], "explanation": "ok"}"#;
        let (ex, _, notes) = parse_fan_output(legacy).unwrap();
        assert_eq!(ex, "ok");
        assert!(notes.is_empty());
        assert!(parse_fan_output("no curve here").is_err());
    }

    #[test]
    fn regenerate_pops() {
        let m = |role: &str, text: &str| Message::new(role, text);
        let mut v = vec![m("user", "a"), m("assistant", "b"), m("user", "c"), m("assistant", "d"), m("assistant", "e")];
        assert_eq!(pop_for_regenerate(&mut v).as_deref(), Some("c"));
        assert_eq!(v.len(), 2);
        let mut v = vec![m("user", "only")];
        assert_eq!(pop_for_regenerate(&mut v).as_deref(), Some("only"));
        assert!(v.is_empty());
        assert!(validate_curve(&json!([[30, 0], [40, 0], [50, 0], [60, 0], [70, 0], [80, 0], [90, 10], [100, 20]])).is_err());
    }
}
