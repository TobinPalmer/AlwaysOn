//! Send to PC persistence + delivery: recents (`/notify/history`), scheduled sends with repeats
//! (`/notify/schedule(d)`), saved phrases (`/notify/phrases`), and interactive toasts for
//! `POST /notify` — quick-reply buttons / a reply box (`notify.reply`) and receipts
//! (`notify.status`: delivered → seen / dismissed). Interactive toasts are Windows-only (WinRT
//! `ToastNotification` events, received in-process while the agent runs); elsewhere `/notify`
//! falls back to a plain desktop notification and the caps say so.
//!
//! Stored in `<data>/desktop/notify.json` (history ≤ 50, scheduled ≤ 100, phrases).
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use ao_core::actions::spec;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{Datelike, Duration as CDuration, LocalResult, NaiveDateTime, TimeZone, Weekday};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::platform::{self, ToastCallback, ToastEvent};

pub const MAX_HIST: usize = 50;
const MAX_SCHED: usize = 100;
const MAX_TEXT: usize = 5000;
const MIN_AHEAD_MS: i64 = 30_000;
const MAX_AHEAD_MS: i64 = 30 * 86_400_000;
/// A schedule that comes due more than this late (PC asleep / agent off) is skipped, not run.
const MAX_LATE_MS: i64 = 30 * 60_000;
const MODES_HIST: &[&str] = &["notify", "speak", "link", "clip", "drop"];
const MODES_SCHED: &[&str] = &["notify", "speak", "link", "clip", "attention"];
/// Windows shows at most 5 toast buttons (the reply box's Send button counts).
const MAX_ACTIONS: usize = 5;

// ------------------------------------------------------------------------------------ types

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Reply {
    pub text: String,
    pub at_ms: i64,
    #[serde(default)]
    pub by: Option<String>,
}

/// One sent item (shape of the PWA's `WireSent`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Entry {
    #[serde(default)]
    pub id: String,
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actions: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_input: Option<bool>,
    #[serde(default)]
    pub reply: Option<Reply>,
    /// `delivered` | `seen` | `dismissed` (Windows toast receipts)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default)]
    pub at_ms: i64,
}

/// A scheduled send (shape of the PWA's `WireScheduled`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Sched {
    #[serde(default)]
    pub id: String,
    pub at_ms: i64,
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actions: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_input: Option<bool>,
    /// attention: volume 0.1..1
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vol: Option<f64>,
    /// `none` | `daily` | `weekdays` | `weekly`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Store {
    #[serde(default)]
    history: Vec<Entry>,
    #[serde(default)]
    scheduled: Vec<Sched>,
    #[serde(default)]
    phrases: Option<Value>,
}

/// Replies / receipts that arrived before the phone recorded the history entry.
#[derive(Default)]
struct Early {
    reply: Option<Reply>,
    status: Option<(String, i64)>,
}

static STORE: Mutex<Option<Store>> = Mutex::new(None);
static EARLY: OnceLock<Mutex<HashMap<String, Early>>> = OnceLock::new();

fn early() -> &'static Mutex<HashMap<String, Early>> {
    EARLY.get_or_init(Default::default)
}

fn file(ctx: &Ctx) -> std::path::PathBuf {
    ctx.paths().sub("desktop").join("notify.json")
}

fn with_store<T>(ctx: &Ctx, f: impl FnOnce(&mut Store) -> (T, bool)) -> T {
    let mut g = STORE.lock();
    let s = g.get_or_insert_with(|| std::fs::read(file(ctx)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default());
    let (out, save) = f(s);
    if save {
        match serde_json::to_vec_pretty(&*s) {
            Ok(b) => {
                if let Err(e) = std::fs::write(file(ctx), b) {
                    tracing::warn!("saving notify store: {e}");
                }
            }
            Err(e) => tracing::warn!("saving notify store: {e}"),
        }
    }
    out
}

pub fn new_id() -> String {
    static N: AtomicU64 = AtomicU64::new(0);
    let mut h = DefaultHasher::new();
    std::time::SystemTime::now().hash(&mut h);
    N.fetch_add(1, Ordering::Relaxed).hash(&mut h);
    std::process::id().hash(&mut h);
    format!("{:010x}", h.finish() & 0xff_ffff_ffff)
}

fn clip_str(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn clean_opt(s: Option<String>, n: usize) -> Option<String> {
    s.map(|s| clip_str(s.trim(), n)).filter(|s| !s.is_empty())
}

/// Trim, drop empties/dupes, cap count and length.
pub fn clean_actions(a: Option<Vec<String>>, max: usize) -> Option<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for s in a.unwrap_or_default() {
        let s = clip_str(s.trim(), 40);
        if !s.is_empty() && !out.contains(&s) && out.len() < max {
            out.push(s);
        }
    }
    (!out.is_empty()).then_some(out)
}

fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

// ------------------------------------------------------------------------------------ history

fn same_send(a: &Entry, b: &Entry) -> bool {
    a.mode == b.mode && a.text == b.text && a.title.as_deref().unwrap_or("") == b.title.as_deref().unwrap_or("")
}

/// Sanitize a history entry from the phone (or the scheduler).
pub fn clean_entry(mut e: Entry, now: i64) -> ApiResult<Entry> {
    if !MODES_HIST.contains(&e.mode.as_str()) {
        return Err(ApiError::bad(format!("unknown mode {:?}", e.mode)));
    }
    if !safe_id(&e.id) {
        e.id = new_id();
    }
    e.title = clean_opt(e.title, 200);
    e.text = clip_str(&e.text, MAX_TEXT);
    if e.text.trim().is_empty() && e.title.is_none() {
        return Err(ApiError::bad("Nothing to record"));
    }
    e.voice = clean_opt(e.voice, 100);
    e.device = clean_opt(e.device, 60);
    e.dest = clean_opt(e.dest, 20);
    e.actions = clean_actions(e.actions, MAX_ACTIONS);
    e.status = e.status.filter(|s| matches!(s.as_str(), "delivered" | "seen" | "dismissed"));
    if let Some(r) = &mut e.reply {
        r.text = clip_str(r.text.trim(), 500);
        r.by = clean_opt(r.by.take(), 60);
    }
    if e.at_ms <= 0 || e.at_ms > now + 86_400_000 {
        e.at_ms = now;
    }
    Ok(e)
}

/// Insert at the top: same id replaced, an unanswered identical send moved up instead of duplicated.
pub fn record(list: &mut Vec<Entry>, e: Entry) {
    list.retain(|x| x.id != e.id && !(same_send(x, &e) && x.reply.is_none()));
    list.insert(0, e);
    list.sort_by_key(|x| std::cmp::Reverse(x.at_ms));
    list.truncate(MAX_HIST);
}

fn add_history(ctx: &Ctx, e: Entry) -> Entry {
    let mut e = e;
    if let Some(x) = early().lock().remove(&e.id) {
        if e.reply.is_none() {
            e.reply = x.reply;
        }
        if let Some((s, at)) = x.status {
            e.status = Some(s);
            e.status_at = Some(at);
        }
    }
    let out = e.clone();
    with_store(ctx, |s| {
        record(&mut s.history, e);
        ((), true)
    });
    out
}

async fn get_history(State(ctx): State<Ctx>) -> Json<Value> {
    let list = with_store(&ctx, |s| (s.history.clone(), false));
    Json(json!({ "entries": list, "max": MAX_HIST }))
}

async fn post_history(State(ctx): State<Ctx>, Json(e): Json<Entry>) -> ApiResult<Json<Value>> {
    let e = clean_entry(e, now_ms())?;
    Ok(Json(json!({ "entry": add_history(&ctx, e) })))
}

async fn clear_history(State(ctx): State<Ctx>) -> Json<Value> {
    with_store(&ctx, |s| {
        s.history.clear();
        ((), true)
    });
    Json(json!({ "ok": true }))
}

async fn delete_history(State(ctx): State<Ctx>, Path(id): Path<String>) -> Json<Value> {
    let found = with_store(&ctx, |s| {
        let n = s.history.len();
        s.history.retain(|e| e.id != id);
        let found = s.history.len() != n;
        (found, found)
    });
    Json(json!({ "ok": true, "removed": found }))
}

// ------------------------------------------------------------------------------------ receipts / replies

/// Toast button arguments → what happened. `None` reply = just opened (seen).
pub fn interpret_activation(args: &str, input: Option<&str>, actions: &[String]) -> Option<String> {
    let typed = input.map(str::trim).filter(|s| !s.is_empty()).map(|s| clip_str(s, 500));
    if let Some(i) = args.strip_prefix("ao:reply:") {
        return i.parse::<usize>().ok().and_then(|i| actions.get(i).cloned());
    }
    if args == "ao:send" {
        return typed;
    }
    // body click: a typed reply still counts if the box had text
    typed.filter(|_| args.is_empty())
}

fn set_status(ctx: &Ctx, id: &str, status: &str) {
    let at = now_ms();
    let found = with_store(ctx, |s| match s.history.iter_mut().find(|e| e.id == id) {
        Some(e) => {
            // seen/dismissed never go back to delivered
            if e.status.as_deref().is_some_and(|x| x != "delivered") && status == "delivered" {
                return (true, false);
            }
            e.status = Some(status.into());
            e.status_at = Some(at);
            (true, true)
        }
        None => (false, false),
    });
    if !found {
        let mut m = early().lock();
        if m.len() > 200 {
            m.clear();
        }
        let x = m.entry(id.to_string()).or_default();
        if !(status == "delivered" && x.status.is_some()) {
            x.status = Some((status.into(), at));
        }
    }
    ctx.hub().emit("notify.status", json!({ "id": id, "status": status, "at_ms": at }));
}

fn set_reply(ctx: &Ctx, id: &str, title: &str, text: String) {
    let at = now_ms();
    let by = std::env::var("USERNAME").or_else(|_| std::env::var("USER")).ok().filter(|s| !s.is_empty());
    let reply = Reply { text: text.clone(), at_ms: at, by: by.clone() };
    let found = with_store(ctx, |s| match s.history.iter_mut().find(|e| e.id == id) {
        Some(e) => {
            e.reply = Some(reply.clone());
            (true, true)
        }
        None => (false, false),
    });
    if !found {
        early().lock().entry(id.to_string()).or_default().reply = Some(reply);
    }
    ctx.hub().emit("notify.reply", json!({ "id": id, "reply": text, "at_ms": at, "by": by }));
    let who = by.unwrap_or_else(|| "Someone".into());
    let about = if title.is_empty() { String::new() } else { format!(" to “{}”", clip_str(title, 60)) };
    ctx.timeline().info("notify", format!("{who} replied “{}”{about}", clip_str(&text, 80)));
}

// ------------------------------------------------------------------------------------ toasts

fn xml_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            '\'' => o.push_str("&apos;"),
            c if (c as u32) < 0x20 && c != '\n' && c != '\t' => {}
            c => o.push(c),
        }
    }
    o
}

/// Toast XML (ToastGeneric) with optional quick-reply buttons (`ao:reply:<index>`) and a reply box
/// (`ao:send` + input `reply`). Button count respects Windows' limit of 5.
pub fn toast_xml(title: &str, body: &str, actions: &[String], reply_input: bool) -> String {
    let mut x = String::from(r#"<toast launch="ao:open" activationType="foreground"><visual><binding template="ToastGeneric">"#);
    x.push_str(&format!("<text>{}</text>", xml_escape(title)));
    if !body.is_empty() {
        x.push_str(&format!("<text>{}</text>", xml_escape(body)));
    }
    x.push_str("</binding></visual>");
    let max = if reply_input { MAX_ACTIONS - 1 } else { MAX_ACTIONS };
    if reply_input || !actions.is_empty() {
        x.push_str("<actions>");
        if reply_input {
            x.push_str(r#"<input id="reply" type="text" placeHolderContent="Type a reply"/>"#);
        }
        for (i, a) in actions.iter().take(max).enumerate() {
            x.push_str(&format!(r#"<action content="{}" arguments="ao:reply:{i}" activationType="foreground"/>"#, xml_escape(a)));
        }
        if reply_input {
            x.push_str(r#"<action content="Send" arguments="ao:send" hint-inputId="reply" activationType="foreground"/>"#);
        }
        x.push_str("</actions>");
    }
    x.push_str("</toast>");
    x
}

pub fn interactive() -> bool {
    platform::toast_supported()
}

/// Show a Send-to-PC notification. Windows: interactive toast with receipts / replies, keyed by
/// `id`; elsewhere (or if the toast API fails) a plain desktop notification.
pub async fn show(ctx: &Ctx, id: &str, title: &str, body: &str, actions: &[String], reply_input: bool) -> ApiResult<()> {
    let title = if title.trim().is_empty() { "AlwaysOn".to_string() } else { clip_str(title, 200) };
    let body = clip_str(body, 1000);
    if interactive() {
        let xml = toast_xml(&title, &body, actions, reply_input);
        let (c, i, t, acts) = (ctx.clone(), id.to_string(), title.clone(), actions.to_vec());
        let cb: ToastCallback = Arc::new(move |ev| match ev {
            ToastEvent::Shown => set_status(&c, &i, "delivered"),
            ToastEvent::Activated { args, input } => {
                set_status(&c, &i, "seen");
                if let Some(r) = interpret_activation(&args, input.as_deref(), &acts) {
                    set_reply(&c, &i, &t, r);
                }
            }
            ToastEvent::Dismissed { by_user } => {
                if by_user {
                    set_status(&c, &i, "dismissed");
                }
            }
        });
        let tag: String = id.chars().take(16).collect();
        let (ctx2, t2, b2) = (ctx.clone(), title.clone(), body.clone());
        std::thread::spawn(move || {
            if let Err(e) = platform::toast_show(&tag, &xml, cb) {
                tracing::warn!("interactive toast failed, falling back: {e}");
                ctx2.notify_desktop(&t2, &b2);
            }
        });
    } else {
        ctx.submit_notification(title, body).await?;
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct NotifyBody {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub actions: Option<Vec<String>>,
    #[serde(default)]
    pub reply_input: Option<bool>,
}

pub async fn post_notify(State(ctx): State<Ctx>, Json(b): Json<NotifyBody>) -> ApiResult<Json<Value>> {
    if b.title.trim().is_empty() && b.body.trim().is_empty() {
        return Err(ApiError::bad("Add a title or message"));
    }
    let reply_input = b.reply_input.unwrap_or(false);
    let actions = clean_actions(b.actions, if reply_input { MAX_ACTIONS - 1 } else { MAX_ACTIONS }).unwrap_or_default();
    let id = new_id();
    show(&ctx, &id, &b.title, &b.body, &actions, reply_input).await?;
    Ok(Json(json!({ "ok": true, "id": id, "interactive": interactive() })))
}

// ------------------------------------------------------------------------------------ schedule

/// Next occurrence of a repeating schedule strictly after `after` (local wall-clock time kept
/// across DST). `none`/unknown → `None`.
pub fn next_occurrence<Tz: TimeZone>(tz: &Tz, at_ms: i64, repeat: &str, after: i64) -> Option<i64> {
    let step = match repeat {
        "daily" | "weekdays" => 1,
        "weekly" => 7,
        _ => return None,
    };
    let start = tz.timestamp_millis_opt(at_ms).single()?.naive_local();
    let resolve = |n: NaiveDateTime| -> Option<i64> {
        match tz.from_local_datetime(&n) {
            LocalResult::Single(d) => Some(d.timestamp_millis()),
            LocalResult::Ambiguous(a, _) => Some(a.timestamp_millis()),
            // spring-forward gap: an hour later exists
            LocalResult::None => tz.from_local_datetime(&(n + CDuration::hours(1))).earliest().map(|d| d.timestamp_millis()),
        }
    };
    let mut n = start;
    for _ in 0..800 {
        n += CDuration::days(step);
        if repeat == "weekdays" {
            while matches!(n.weekday(), Weekday::Sat | Weekday::Sun) {
                n += CDuration::days(1);
            }
        }
        let t = resolve(n)?;
        if t > after {
            return Some(t);
        }
    }
    None
}

pub fn clean_sched(mut s: Sched, now: i64) -> ApiResult<Sched> {
    if !MODES_SCHED.contains(&s.mode.as_str()) {
        return Err(ApiError::bad(format!("unknown mode {:?}", s.mode)));
    }
    if s.at_ms < now + MIN_AHEAD_MS {
        return Err(ApiError::bad("Pick a time in the future"));
    }
    if s.at_ms > now + MAX_AHEAD_MS {
        return Err(ApiError::bad("Schedules can be up to 30 days ahead"));
    }
    s.title = clean_opt(s.title, 200);
    s.text = clip_str(&s.text, MAX_TEXT);
    if s.text.trim().is_empty() && s.title.is_none() && s.mode != "attention" {
        return Err(ApiError::bad("Nothing to send"));
    }
    if s.mode == "link" && !crate::misc::url_allowed(&s.text) {
        return Err(ApiError::bad("That kind of link can’t be opened on your PC"));
    }
    s.repeat = s.repeat.filter(|r| matches!(r.as_str(), "daily" | "weekdays" | "weekly" | "none"));
    s.voice = clean_opt(s.voice, 100);
    s.device = clean_opt(s.device, 60);
    s.vol = s.vol.map(|v| v.clamp(0.1, 1.0));
    s.rate = s.rate.map(|r| r.clamp(-10.0, 10.0));
    let ri = s.reply_input.unwrap_or(false);
    s.actions = clean_actions(s.actions, if ri { MAX_ACTIONS - 1 } else { MAX_ACTIONS });
    Ok(s)
}

async fn get_scheduled(State(ctx): State<Ctx>) -> Json<Value> {
    let mut list = with_store(&ctx, |s| (s.scheduled.clone(), false));
    list.sort_by_key(|s| s.at_ms);
    Json(json!({ "scheduled": list }))
}

async fn post_schedule(State(ctx): State<Ctx>, Json(s): Json<Sched>) -> ApiResult<Json<Value>> {
    let mut s = clean_sched(s, now_ms())?;
    s.id = new_id();
    let out = s.clone();
    with_store(&ctx, |st| {
        if st.scheduled.len() >= MAX_SCHED {
            return (Err(ApiError::bad("Too many scheduled sends")), false);
        }
        st.scheduled.push(s);
        (Ok(()), true)
    })?;
    Ok(Json(json!({ "scheduled": out })))
}

async fn patch_scheduled(State(ctx): State<Ctx>, Path(id): Path<String>, Json(patch): Json<Value>) -> ApiResult<Json<Value>> {
    let cur = with_store(&ctx, |st| (st.scheduled.iter().find(|s| s.id == id).cloned(), false))
        .ok_or_else(|| ApiError::NotFound("That scheduled send is gone".into()))?;
    // merge the patch over the current item (fields not sent stay as they were)
    let mut v = serde_json::to_value(&cur).map_err(|e| ApiError::internal(e.to_string()))?;
    if let (Some(o), Some(p)) = (v.as_object_mut(), patch.as_object()) {
        for (k, x) in p {
            if k != "id" {
                o.insert(k.clone(), x.clone());
            }
        }
    }
    let next: Sched = serde_json::from_value(v).map_err(|e| ApiError::bad(format!("bad schedule: {e}")))?;
    let mut next = clean_sched(next, now_ms())?;
    next.id = id.clone();
    let out = next.clone();
    let ok = with_store(&ctx, |st| match st.scheduled.iter_mut().find(|s| s.id == id) {
        Some(s) => {
            *s = next;
            (true, true)
        }
        None => (false, false),
    });
    if !ok {
        return Err(ApiError::NotFound("That scheduled send is gone".into()));
    }
    Ok(Json(json!({ "scheduled": out })))
}

async fn delete_scheduled(State(ctx): State<Ctx>, Path(id): Path<String>) -> Json<Value> {
    let found = with_store(&ctx, |st| {
        let n = st.scheduled.len();
        st.scheduled.retain(|s| s.id != id);
        let f = st.scheduled.len() != n;
        (f, f)
    });
    Json(json!({ "ok": true, "removed": found }))
}

/// Run one scheduled send; returns the history entry it made (attention makes none).
async fn run_sched(ctx: &Ctx, s: &Sched) -> ApiResult<Option<Entry>> {
    let mut e = Entry {
        id: new_id(),
        mode: s.mode.clone(),
        title: s.title.clone(),
        text: s.text.clone(),
        rate: s.rate,
        voice: s.voice.clone(),
        actions: s.actions.clone(),
        reply_input: s.reply_input,
        device: s.device.clone(),
        at_ms: now_ms(),
        ..Default::default()
    };
    match s.mode.as_str() {
        "notify" => show(ctx, &e.id, s.title.as_deref().unwrap_or(""), &s.text, s.actions.as_deref().unwrap_or(&[]), s.reply_input.unwrap_or(false)).await?,
        "speak" => crate::misc::speak(&s.text, s.rate.map(|r| r.round() as i32), s.voice.as_deref()).await?,
        "link" => crate::misc::open_url(&s.text).await?,
        "clip" => crate::misc::clipboard_set_text(s.text.clone()).await?,
        "attention" => {
            let msg = Some(s.text.clone()).filter(|t| !t.trim().is_empty());
            crate::misc::find_pc(ctx, msg, s.vol, true).await?;
            return Ok(None);
        }
        m => return Err(ApiError::bad(format!("unknown mode {m}"))),
    }
    e = add_history(ctx, e);
    Ok(Some(e))
}

/// What to do with due items: (to run now, to skip as missed). Repeats roll forward either way.
pub fn take_due<Tz: TimeZone>(tz: &Tz, list: &mut Vec<Sched>, now: i64) -> (Vec<Sched>, Vec<Sched>) {
    let (mut run, mut missed) = (Vec::new(), Vec::new());
    let mut keep = Vec::with_capacity(list.len());
    for s in list.drain(..) {
        if s.at_ms > now {
            keep.push(s);
            continue;
        }
        if now - s.at_ms <= MAX_LATE_MS {
            run.push(s.clone());
        } else {
            missed.push(s.clone());
        }
        if let Some(next) = next_occurrence(tz, s.at_ms, s.repeat.as_deref().unwrap_or("none"), now) {
            keep.push(Sched { at_ms: next, ..s });
        }
    }
    *list = keep;
    (run, missed)
}

async fn scheduler(ctx: Ctx) {
    loop {
        tokio::time::sleep(Duration::from_secs(10)).await;
        let now = now_ms();
        let (run, missed) = with_store(&ctx, |st| {
            if !st.scheduled.iter().any(|s| s.at_ms <= now) {
                return ((Vec::new(), Vec::new()), false);
            }
            (take_due(&chrono::Local, &mut st.scheduled, now), true)
        });
        for s in missed {
            ctx.timeline().info("notify", format!("Skipped a scheduled {} (the PC was asleep or off when it was due)", s.mode));
        }
        for s in run {
            if let Err(e) = run_sched(&ctx, &s).await {
                ctx.timeline().warn("notify", format!("Scheduled {} failed: {e}", s.mode));
            }
        }
    }
}

// ------------------------------------------------------------------------------------ phrases

/// `{ group: [phrase, …] }` with sane limits.
pub fn clean_phrases(v: Value) -> ApiResult<Value> {
    let o = v.as_object().ok_or_else(|| ApiError::bad("phrases must be an object"))?;
    if o.len() > 20 {
        return Err(ApiError::bad("too many phrase groups"));
    }
    let mut out = serde_json::Map::new();
    for (k, list) in o {
        let arr = list.as_array().ok_or_else(|| ApiError::bad("each phrase group must be a list"))?;
        let items: Vec<Value> = arr.iter().filter_map(|x| x.as_str()).map(|s| clip_str(s.trim(), 300)).filter(|s| !s.is_empty()).take(50).map(Value::from).collect();
        out.insert(clip_str(k, 40), Value::Array(items));
    }
    Ok(Value::Object(out))
}

async fn get_phrases(State(ctx): State<Ctx>) -> Json<Value> {
    Json(with_store(&ctx, |s| (s.phrases.clone().unwrap_or_else(|| json!({})), false)))
}

async fn put_phrases(State(ctx): State<Ctx>, Json(v): Json<Value>) -> ApiResult<Json<Value>> {
    let p = clean_phrases(v)?;
    with_store(&ctx, |s| {
        s.phrases = Some(p);
        ((), true)
    });
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------------------------ wiring

pub fn start(ctx: &Ctx) {
    let rich = interactive();
    ctx.set_cap("notify_history", true);
    ctx.set_cap("notify_schedule", true);
    ctx.set_cap("notify_repeat", true);
    ctx.set_cap("notify_actions", rich);
    ctx.set_cap("notify_reply_input", rich);
    ctx.set_cap("notify_receipts", rich);
    tokio::spawn(scheduler(ctx.clone()));

    let a = ctx.actions();
    a.register(spec("notify.scheduled", "List scheduled Send-to-PC messages"), |c, _a: Value| async move {
        let list = with_store(&c, |s| (s.scheduled.clone(), false));
        Ok(json!({ "scheduled": list }))
    });
    a.register(spec("notify.unschedule", "Cancel a scheduled Send-to-PC message").args(json!({ "id": "scheduled id" })), |c, a: Value| async move {
        let id = a.get("id").and_then(Value::as_str).ok_or_else(|| ApiError::bad("id required"))?.to_string();
        let found = with_store(&c, |st| {
            let n = st.scheduled.len();
            st.scheduled.retain(|s| s.id != id);
            let f = st.scheduled.len() != n;
            (f, f)
        });
        Ok(json!({ "ok": true, "removed": found }))
    });
}

pub fn routes() -> ModRouter {
    Router::new()
        .route("/notify/history", get(get_history).post(post_history).delete(clear_history))
        .route("/notify/history/{id}", delete(delete_history))
        .route("/notify/scheduled", get(get_scheduled))
        .route("/notify/schedule", post(post_schedule))
        .route("/notify/scheduled/{id}", delete(delete_scheduled).patch(patch_scheduled))
        .route("/notify/phrases", get(get_phrases).put(put_phrases))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{FixedOffset, Utc};

    fn ent(id: &str, text: &str, at: i64) -> Entry {
        Entry { id: id.into(), mode: "notify".into(), text: text.into(), at_ms: at, ..Default::default() }
    }

    #[test]
    fn history_dedupe() {
        let mut l = Vec::new();
        record(&mut l, ent("a", "hi", 1));
        record(&mut l, ent("b", "yo", 2));
        record(&mut l, ent("c", "hi", 3));
        assert_eq!(l.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["c", "b"]);
        // answered sends are kept
        l[0].reply = Some(Reply { text: "ok".into(), at_ms: 4, by: None });
        record(&mut l, ent("d", "hi", 5));
        assert_eq!(l.len(), 3);
        for i in 0..60 {
            record(&mut l, ent(&format!("x{i}"), &i.to_string(), 10 + i));
        }
        assert_eq!(l.len(), MAX_HIST);
        assert_eq!(l[0].id, "x59");
    }

    #[test]
    fn entry_cleaning() {
        let now = 1_000_000;
        assert!(clean_entry(Entry { mode: "nope".into(), text: "x".into(), ..Default::default() }, now).is_err());
        assert!(clean_entry(Entry { mode: "notify".into(), ..Default::default() }, now).is_err());
        let e = clean_entry(Entry { id: "../x".into(), mode: "speak".into(), text: "hi".into(), status: Some("bogus".into()), ..Default::default() }, now).unwrap();
        assert_ne!(e.id, "../x");
        assert_eq!(e.at_ms, now);
        assert_eq!(e.status, None);
        assert_eq!(clean_actions(Some(vec![" a ".into(), "a".into(), "".into(), "b".into()]), 5), Some(vec!["a".into(), "b".into()]));
        assert_eq!(clean_actions(Some(vec!["".into()]), 5), None);
    }

    #[test]
    fn activation() {
        let acts = vec!["On my way".to_string(), "Give me 5".to_string()];
        assert_eq!(interpret_activation("ao:reply:1", None, &acts).as_deref(), Some("Give me 5"));
        assert_eq!(interpret_activation("ao:reply:9", None, &acts), None);
        assert_eq!(interpret_activation("ao:send", Some("  be right there "), &acts).as_deref(), Some("be right there"));
        assert_eq!(interpret_activation("ao:send", Some("  "), &acts), None);
        assert_eq!(interpret_activation("ao:open", None, &acts), None);
    }

    #[test]
    fn xml() {
        let x = toast_xml("Dinner <now> & \"hot\"", "", &["Yes".into(), "No".into()], true);
        assert!(x.contains("<text>Dinner &lt;now&gt; &amp; &quot;hot&quot;</text>"));
        assert!(x.contains(r#"arguments="ao:reply:1""#));
        assert!(x.contains(r#"<input id="reply""#));
        assert!(x.contains(r#"hint-inputId="reply""#));
        let many: Vec<String> = (0..9).map(|i| i.to_string()).collect();
        assert_eq!(toast_xml("t", "b", &many, true).matches("<action ").count(), 5);
        assert_eq!(toast_xml("t", "b", &many, false).matches("<action ").count(), 5);
        assert!(!toast_xml("t", "b", &[], false).contains("<actions>"));
    }

    #[test]
    fn repeats() {
        let tz = Utc;
        // Mon 2026-03-02 09:00 UTC
        let mon = Utc.with_ymd_and_hms(2026, 3, 2, 9, 0, 0).unwrap().timestamp_millis();
        let fri = Utc.with_ymd_and_hms(2026, 3, 6, 9, 0, 0).unwrap().timestamp_millis();
        let next_mon = Utc.with_ymd_and_hms(2026, 3, 9, 9, 0, 0).unwrap().timestamp_millis();
        assert_eq!(next_occurrence(&tz, mon, "daily", mon), Some(mon + 86_400_000));
        assert_eq!(next_occurrence(&tz, fri, "weekdays", fri), Some(next_mon));
        assert_eq!(next_occurrence(&tz, mon, "weekly", mon), Some(next_mon));
        assert_eq!(next_occurrence(&tz, mon, "none", mon), None);
        // catches up past several missed days
        assert_eq!(next_occurrence(&tz, mon, "daily", mon + 3 * 86_400_000 + 1), Some(mon + 4 * 86_400_000));
        // fixed offset keeps the wall clock
        let pst = FixedOffset::west_opt(8 * 3600).unwrap();
        let t = pst.with_ymd_and_hms(2026, 3, 2, 21, 0, 0).unwrap().timestamp_millis();
        assert_eq!(next_occurrence(&pst, t, "daily", t), Some(t + 86_400_000));
    }

    #[test]
    fn due_handling() {
        let now = 10 * 86_400_000;
        let mk = |id: &str, at: i64, rep: &str| Sched { id: id.into(), at_ms: at, mode: "speak".into(), text: "x".into(), repeat: Some(rep.into()), ..Default::default() };
        let mut l = vec![mk("future", now + 5, "none"), mk("now", now - 1000, "none"), mk("late", now - 3_600_000, "none"), mk("daily", now - 1000, "daily")];
        let (run, missed) = take_due(&Utc, &mut l, now);
        assert_eq!(run.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["now", "daily"]);
        assert_eq!(missed.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["late"]);
        assert_eq!(l.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["future", "daily"]);
        assert_eq!(l[1].at_ms, now - 1000 + 86_400_000);
    }

    #[test]
    fn sched_cleaning() {
        let now = 1_000_000_000;
        let base = Sched { at_ms: now + 60_000, mode: "notify".into(), text: "hi".into(), ..Default::default() };
        assert!(clean_sched(base.clone(), now).is_ok());
        assert!(clean_sched(Sched { at_ms: now + 1000, ..base.clone() }, now).is_err());
        assert!(clean_sched(Sched { at_ms: now + MAX_AHEAD_MS + 1, ..base.clone() }, now).is_err());
        assert!(clean_sched(Sched { mode: "drop".into(), ..base.clone() }, now).is_err());
        assert!(clean_sched(Sched { text: " ".into(), ..base.clone() }, now).is_err());
        assert!(clean_sched(Sched { mode: "attention".into(), text: "".into(), ..base.clone() }, now).is_ok());
        assert!(clean_sched(Sched { mode: "link".into(), text: "file:///c:/x".into(), ..base.clone() }, now).is_err());
        let s = clean_sched(Sched { repeat: Some("hourly".into()), vol: Some(3.0), ..base }, now).unwrap();
        assert_eq!(s.repeat, None);
        assert_eq!(s.vol, Some(1.0));
    }

    #[test]
    fn phrases() {
        let p = clean_phrases(json!({ "notify": ["  Dinner! ", "", 3], "speak": [] })).unwrap();
        assert_eq!(p, json!({ "notify": ["Dinner!"], "speak": [] }));
        assert!(clean_phrases(json!(["x"])).is_err());
        assert!(clean_phrases(json!({ "a": "x" })).is_err());
    }
}
