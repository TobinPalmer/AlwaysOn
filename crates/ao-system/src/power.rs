//! Power actions (lock / sleep / hibernate / restart / shutdown / logout / display off), delayed
//! scheduling with cancel, and keep-awake.
use std::time::Duration;

use ao_core::actions::spec;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::Json;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::task::JoinHandle;

use crate::platform::{self, KeepAwake, PowerOp};
use crate::util::args;

/// Longest allowed delay (7 days).
const MAX_DELAY_S: u64 = 7 * 24 * 3600;
/// Longest keep-awake duration (7 days); `None` = until turned off.
const MAX_KEEP_AWAKE_MIN: u64 = 7 * 24 * 60;

/// Longest idle requirement for a scheduled action (1 day).
const MAX_REQUIRE_IDLE_S: u64 = 86_400;
/// How far an idle-gated action is pushed back each time the user is still active.
const IDLE_POSTPONE_MS: i64 = 15 * 60_000;

struct Scheduled {
    id: u64,
    op: PowerOp,
    at_ms: i64,
    /// Original delay and when it was scheduled, so clients can draw progress.
    delay_s: u64,
    scheduled_ms: i64,
    require_idle_s: Option<u64>,
    wake_at_ms: Option<i64>,
    task: JoinHandle<()>,
}

/// Extra conditions for a power action (`POST /power/{op}` body / action args).
#[derive(Debug, Default, Clone, Copy)]
pub struct OpExtra {
    /// Postpone (15 min at a time) until the user has been idle this long.
    pub require_idle_s: Option<u64>,
    /// Sleep/hibernate only: arm a wake timer for this time first.
    pub wake_at_ms: Option<i64>,
}

/// Keep awake until a process quits or a detected job (`GET /power/jobs`) finishes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum KeepUntil {
    Process {
        app: String,
        #[serde(default)]
        title: String,
    },
    Job {
        job_id: String,
        #[serde(default)]
        app: String,
        #[serde(default)]
        title: String,
    },
}

impl KeepUntil {
    fn title(&self) -> String {
        let (app, title) = match self {
            KeepUntil::Process { app, title } | KeepUntil::Job { app, title, .. } => (app, title),
        };
        if title.trim().is_empty() {
            app.trim_end_matches(".exe").trim_end_matches(".EXE").to_string()
        } else {
            title.clone()
        }
    }
}

struct Awake {
    _guard: KeepAwake,
    until_ms: Option<i64>,
    until: Option<KeepUntil>,
    display: bool,
    since_ms: i64,
    timer: Option<JoinHandle<()>>,
    id: u64,
}

#[derive(Default)]
struct PowerState {
    scheduled: Option<Scheduled>,
    awake: Option<Awake>,
    next_id: u64,
}

static STATE: Lazy<Mutex<PowerState>> = Lazy::new(Default::default);

#[derive(Serialize)]
struct ScheduledView {
    action: PowerOp,
    at_ms: i64,
    in_s: i64,
    delay_s: u64,
    scheduled_ms: i64,
    require_idle_s: Option<u64>,
    wake_at_ms: Option<i64>,
}

pub(crate) fn state_json() -> Value {
    let (wake, reboot, mem_trend) = (crate::powerinfo::wake_json(), crate::powerinfo::reboot_json(), crate::powerinfo::mem_trend_json());
    let s = STATE.lock();
    let now = now_ms();
    json!({
        "wake": wake,
        "reboot": reboot,
        "mem_trend": mem_trend,
        "supported": platform::power_supported(),
        "actions": ["lock", "sleep", "hibernate", "restart", "shutdown", "logout", "display_off"],
        "scheduled": s.scheduled.as_ref().map(|x| ScheduledView {
            action: x.op,
            at_ms: x.at_ms,
            in_s: ((x.at_ms - now) / 1000).max(0),
            delay_s: x.delay_s,
            scheduled_ms: x.scheduled_ms,
            require_idle_s: x.require_idle_s,
            wake_at_ms: x.wake_at_ms,
        }),
        "keep_awake": match &s.awake {
            Some(a) => json!({ "active": true, "until_ms": a.until_ms, "display": a.display, "since_ms": a.since_ms, "until": a.until }),
            None => json!({ "active": false, "until_ms": null, "display": false, "since_ms": null, "until": null }),
        },
    })
}

pub(crate) fn publish(ctx: &Ctx) -> Value {
    let v = state_json();
    ctx.hub().publish("power", &v);
    v
}

fn label(op: PowerOp) -> &'static str {
    match op {
        PowerOp::Lock => "Lock",
        PowerOp::Sleep => "Sleep",
        PowerOp::Hibernate => "Hibernate",
        PowerOp::Restart => "Restart",
        PowerOp::Shutdown => "Shut down",
        PowerOp::Logout => "Sign out",
        PowerOp::DisplayOff => "Display off",
    }
}

fn fmt_delay(s: u64) -> String {
    if s >= 3600 {
        format!("{}h {}m", s / 3600, (s % 3600) / 60)
    } else if s >= 60 {
        format!("{}m {}s", s / 60, s % 60)
    } else {
        format!("{s}s")
    }
}

fn action_title(op: PowerOp) -> &'static str {
    match op {
        PowerOp::Lock => "Lock the PC",
        PowerOp::Sleep => "Put the PC to sleep",
        PowerOp::Hibernate => "Hibernate the PC",
        PowerOp::Restart => "Restart the PC",
        PowerOp::Shutdown => "Shut down the PC",
        PowerOp::Logout => "Sign the user out",
        PowerOp::DisplayOff => "Turn the display off",
    }
}

/// Ops that take the machine (and this agent) away: run them after the HTTP reply has gone out.
fn detaches(op: PowerOp) -> bool {
    matches!(op, PowerOp::Sleep | PowerOp::Hibernate | PowerOp::Restart | PowerOp::Shutdown | PowerOp::Logout)
}

async fn execute(ctx: &Ctx, op: PowerOp) -> Result<(), ApiError> {
    ctx.timeline().warn("power", label(op).to_string());
    let r = platform::power_op(op).await;
    if let Err(e) = &r {
        ctx.timeline().error("power", format!("{} failed: {e}", label(op)));
    }
    r
}

fn validate_extra(op: PowerOp, delay: u64, x: &OpExtra) -> Result<(), ApiError> {
    if let Some(w) = x.wake_at_ms {
        if !matches!(op, PowerOp::Sleep | PowerOp::Hibernate) {
            return Err(ApiError::bad("wake_at_ms only applies to sleep and hibernate"));
        }
        crate::powerinfo::validate_wake_at(w, now_ms() + (delay as i64) * 1000)?;
    }
    if let Some(r) = x.require_idle_s {
        if r == 0 || r > MAX_REQUIRE_IDLE_S {
            return Err(ApiError::bad(format!("require_idle_s must be 1-{MAX_REQUIRE_IDLE_S}")));
        }
        if platform::idle_seconds().is_none() {
            return Err(ApiError::bad("this PC doesn't report idle time, so require_idle_s can't be used"));
        }
    }
    Ok(())
}

/// Clear the scheduled slot if it still belongs to task `id`.
fn take_scheduled(id: u64) -> bool {
    let mut s = STATE.lock();
    if s.scheduled.as_ref().map(|x| x.id == id).unwrap_or(false) {
        s.scheduled = None;
        true
    } else {
        false
    }
}

pub async fn run(ctx: &Ctx, op: PowerOp, delay_s: Option<u64>, extra: OpExtra) -> Result<Value, ApiError> {
    if !platform::power_supported() {
        return Err(ApiError::unsupported("power control on this host"));
    }
    let delay = delay_s.unwrap_or(0);
    if delay > MAX_DELAY_S {
        return Err(ApiError::bad(format!("delay_s must be ≤ {MAX_DELAY_S}")));
    }
    validate_extra(op, delay, &extra)?;
    if delay == 0 && extra.require_idle_s.is_none() {
        if let Some(w) = extra.wake_at_ms {
            crate::powerinfo::arm_timer(Some(w))?;
            ctx.timeline().info("power", format!("Wake timer set for {}", crate::util::fmt_local(w)));
        }
        if detaches(op) {
            let c = ctx.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(600)).await;
                let _ = execute(&c, op).await;
            });
            return Ok(json!({ "ok": true, "action": op, "scheduled": false }));
        }
        execute(ctx, op).await?;
        return Ok(json!({ "ok": true, "action": op, "scheduled": false }));
    }

    let at_ms = now_ms() + (delay as i64) * 1000;
    let id = {
        let mut s = STATE.lock();
        s.next_id += 1;
        s.next_id
    };
    let c = ctx.clone();
    let task = tokio::spawn(async move {
        // Warn one minute ahead for long delays.
        if delay > 120 {
            tokio::time::sleep(Duration::from_secs(delay - 60)).await;
            if extra.require_idle_s.is_none() {
                c.notify_desktop("AlwaysOn", &format!("{} in 1 minute (cancel from your phone)", label(op)));
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        } else {
            tokio::time::sleep(Duration::from_secs(delay)).await;
        }
        if let Some(req) = extra.require_idle_s {
            let give_up = now_ms() + 86_400_000;
            let mut postponed = 0u32;
            while platform::idle_seconds().unwrap_or(u64::MAX) < req {
                if now_ms() >= give_up {
                    if take_scheduled(id) {
                        publish(&c);
                        c.timeline().warn(
                            "power",
                            format!("{} skipped: the PC was never idle for {} within a day", label(op), fmt_delay(req)),
                        );
                    }
                    return;
                }
                {
                    let mut s = STATE.lock();
                    match s.scheduled.as_mut() {
                        Some(x) if x.id == id => x.at_ms = now_ms() + IDLE_POSTPONE_MS,
                        _ => return,
                    }
                }
                publish(&c);
                if postponed == 0 {
                    c.timeline().info(
                        "power",
                        format!("{} postponed: waiting until the PC has been idle for {} (checks every 15 min)", label(op), fmt_delay(req)),
                    );
                }
                postponed += 1;
                tokio::time::sleep(Duration::from_millis(IDLE_POSTPONE_MS as u64)).await;
            }
        }
        if !take_scheduled(id) {
            return;
        }
        publish(&c);
        if let Some(w) = extra.wake_at_ms {
            let armed = if w < now_ms() + 60_000 {
                Err(ApiError::bad("the wake time has already passed"))
            } else {
                crate::powerinfo::arm_timer(Some(w))
            };
            if let Err(e) = armed {
                c.timeline().error("power", format!("{} cancelled: couldn't set the wake timer ({e})", label(op)));
                return;
            }
            c.timeline().info("power", format!("Wake timer set for {}", crate::util::fmt_local(w)));
            publish(&c);
        }
        let _ = execute(&c, op).await;
    });
    {
        let mut s = STATE.lock();
        if let Some(prev) = s.scheduled.take() {
            prev.task.abort();
        }
        s.scheduled = Some(Scheduled {
            id,
            op,
            at_ms,
            delay_s: delay,
            scheduled_ms: at_ms - (delay as i64) * 1000,
            require_idle_s: extra.require_idle_s,
            wake_at_ms: extra.wake_at_ms,
            task,
        });
    }
    let mut msg = if delay == 0 { format!("{} when the PC is idle", label(op)) } else { format!("{} scheduled in {}", label(op), fmt_delay(delay)) };
    if let Some(r) = extra.require_idle_s {
        if delay > 0 {
            msg.push_str(&format!(" (once idle for {})", fmt_delay(r)));
        } else {
            msg.push_str(&format!(" for {}", fmt_delay(r)));
        }
    }
    if let Some(w) = extra.wake_at_ms {
        msg.push_str(&format!(", waking {}", crate::util::fmt_local(w)));
    }
    ctx.timeline().info("power", msg.clone());
    ctx.notify_desktop("AlwaysOn", &msg);
    let mut v = publish(ctx);
    v["ok"] = json!(true);
    Ok(v)
}

pub async fn cancel(ctx: &Ctx) -> Value {
    let prev = STATE.lock().scheduled.take();
    if let Some(p) = &prev {
        p.task.abort();
        ctx.timeline().info("power", format!("Scheduled {} cancelled", label(p.op).to_lowercase()));
        ctx.notify_desktop("AlwaysOn", &format!("Scheduled {} cancelled", label(p.op).to_lowercase()));
    }
    // Also abort any `shutdown /t` started outside AlwaysOn.
    platform::cancel_os_shutdown().await;
    let mut v = publish(ctx);
    v["cancelled"] = json!(prev.is_some());
    v
}

/// End keep-awake `id` (if still current) because its `until` condition finished.
fn end_keep_awake(ctx: &Ctx, id: u64) {
    let ended = {
        let mut s = STATE.lock();
        if s.awake.as_ref().map(|a| a.id == id).unwrap_or(false) {
            s.awake.take()
        } else {
            None
        }
    };
    if let Some(a) = ended {
        let what = a.until.as_ref().map(|u| u.title()).unwrap_or_else(|| "the job".into());
        ctx.timeline().info("power", format!("Keep awake ended — {what} finished"));
        publish(ctx);
    }
}

async fn process_running(app: String) -> bool {
    crate::util::blocking(move || Ok(crate::powerinfo::process_running(&app))).await.unwrap_or(true)
}

async fn job_running(job_id: String, app: String) -> bool {
    crate::util::blocking(move || Ok(crate::powerinfo::jobs().iter().any(|j| j.id == job_id) || (!app.is_empty() && crate::powerinfo::process_running(&app))))
        .await
        .unwrap_or(true)
}

/// Watch an `until` condition; ends keep-awake after the process/job has been gone for a while.
fn watch_until(ctx: &Ctx, id: u64, until: KeepUntil) -> JoinHandle<()> {
    let c = ctx.clone();
    tokio::spawn(async move {
        let mut misses = 0u32;
        loop {
            let (alive, every, max_misses) = match &until {
                KeepUntil::Process { app, .. } => (process_running(app.clone()).await, 10, 2),
                KeepUntil::Job { job_id, .. } => {
                    let alive = crate::util::blocking({
                        let j = job_id.clone();
                        move || Ok(crate::powerinfo::jobs().iter().any(|x| x.id == j))
                    })
                    .await
                    .unwrap_or(true);
                    (alive, 30, 3)
                }
            };
            misses = if alive { 0 } else { misses + 1 };
            if misses >= max_misses {
                end_keep_awake(&c, id);
                return;
            }
            tokio::time::sleep(Duration::from_secs(every)).await;
        }
    })
}

pub async fn set_keep_awake(ctx: &Ctx, enabled: bool, minutes: Option<u64>, display: bool, until: Option<KeepUntil>) -> Result<Value, ApiError> {
    if !enabled {
        let prev = STATE.lock().awake.take();
        if let Some(a) = prev {
            if let Some(t) = a.timer {
                t.abort();
            }
            ctx.timeline().info("power", "Keep awake off");
        }
        return Ok(publish(ctx));
    }
    // `until` replaces the minutes expiry.
    let minutes = if until.is_some() { None } else { minutes };
    if let Some(m) = minutes {
        if m == 0 || m > MAX_KEEP_AWAKE_MIN {
            return Err(ApiError::bad(format!("minutes must be 1-{MAX_KEEP_AWAKE_MIN}")));
        }
    }
    match &until {
        Some(KeepUntil::Process { app, .. }) => {
            if app.trim().is_empty() {
                return Err(ApiError::bad("until.app is required"));
            }
            if !process_running(app.clone()).await {
                return Err(ApiError::bad(format!("{} isn't running", app.trim_end_matches(".exe"))));
            }
        }
        Some(KeepUntil::Job { job_id, app, .. }) if !job_running(job_id.clone(), app.clone()).await => {
            return Err(ApiError::bad("That job has already finished"));
        }
        Some(KeepUntil::Job { .. }) => {}
        None => {}
    }
    // Drop the old request before taking a new one.
    if let Some(a) = STATE.lock().awake.take() {
        if let Some(t) = a.timer {
            t.abort();
        }
    }
    let guard = platform::keep_awake(display)?;
    let until_ms = minutes.map(|m| now_ms() + (m as i64) * 60_000);
    let id = {
        let mut s = STATE.lock();
        s.next_id += 1;
        s.next_id
    };
    let timer = match &until {
        Some(u) => Some(watch_until(ctx, id, u.clone())),
        None => minutes.map(|m| {
            let c = ctx.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(m * 60)).await;
                let expired = {
                    let mut s = STATE.lock();
                    if s.awake.as_ref().map(|a| a.id == id).unwrap_or(false) {
                        s.awake.take()
                    } else {
                        None
                    }
                };
                if expired.is_some() {
                    c.timeline().info("power", "Keep awake expired");
                    publish(&c);
                }
            })
        }),
    };
    let msg = match (&until, minutes) {
        (Some(u), _) => format!("Keep awake until {} finishes", u.title()),
        (None, Some(m)) => format!("Keep awake for {}", fmt_delay(m * 60)),
        (None, None) => "Keep awake on".to_string(),
    };
    STATE.lock().awake = Some(Awake { _guard: guard, until_ms, until, display, since_ms: now_ms(), timer, id });
    ctx.timeline().info("power", msg);
    Ok(publish(ctx))
}

// ───────────────────────────── HTTP ─────────────────────────────

#[derive(Deserialize, Default)]
struct OpBody {
    delay_s: Option<u64>,
    require_idle_s: Option<u64>,
    wake_at_ms: Option<i64>,
}

impl OpBody {
    fn extra(&self) -> OpExtra {
        OpExtra { require_idle_s: self.require_idle_s, wake_at_ms: self.wake_at_ms }
    }
}

#[derive(Deserialize)]
struct KeepAwakeBody {
    enabled: bool,
    minutes: Option<u64>,
    #[serde(default)]
    display: bool,
    until: Option<KeepUntil>,
}

async fn get_power() -> Json<Value> {
    Json(state_json())
}

async fn post_op(State(ctx): State<Ctx>, Path(op): Path<String>, body: Option<Json<OpBody>>) -> ApiResult<Json<Value>> {
    let body = body.map(|b| b.0).unwrap_or_default();
    if op == "cancel" {
        return Ok(Json(cancel(&ctx).await));
    }
    if op == "keep-awake" || op == "keep_awake" {
        return Err(ApiError::bad("use POST /power/keep-awake with {enabled, minutes?, display?}"));
    }
    let op = PowerOp::parse(&op).ok_or_else(|| ApiError::bad(format!("unknown power action '{op}'")))?;
    Ok(Json(run(&ctx, op, body.delay_s, body.extra()).await?))
}

async fn plans_json() -> Result<Value, ApiError> {
    let plans = platform::power_plans().await?;
    let active = plans.iter().find(|p| p.active).map(|p| p.id.clone());
    Ok(json!({ "plans": plans, "active": active }))
}

pub async fn set_plan(ctx: &Ctx, id: &str) -> Result<Value, ApiError> {
    let id = id.trim();
    let plans = platform::power_plans().await?;
    let plan = plans
        .iter()
        .find(|p| p.id.eq_ignore_ascii_case(id) || p.name.eq_ignore_ascii_case(id))
        .ok_or_else(|| ApiError::NotFound(format!("no power plan '{id}'")))?;
    platform::set_power_plan(&plan.id).await?;
    ctx.timeline().info("power", format!("Power plan set to {}", plan.name));
    plans_json().await
}

#[derive(Deserialize)]
struct PlanBody {
    id: String,
}

async fn get_plans() -> ApiResult<Json<Value>> {
    Ok(Json(plans_json().await?))
}

async fn post_plan(State(ctx): State<Ctx>, Json(b): Json<PlanBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_plan(&ctx, &b.id).await?))
}

async fn post_keep_awake(State(ctx): State<Ctx>, Json(b): Json<KeepAwakeBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_keep_awake(&ctx, b.enabled, b.minutes, b.display, b.until).await?))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/power", get(get_power))
        .route("/power/keep-awake", post(post_keep_awake))
        .route("/power/plans", get(get_plans))
        .route("/power/plan", post(post_plan))
        .route("/power/{op}", post(post_op))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("power", platform::power_supported());
    ctx.set_cap("power_plans", cfg!(windows) || (cfg!(target_os = "linux") && ao_core::cmd::which("powerprofilesctl")));
    publish(ctx);
    let a = ctx.actions();
    for op in [
        PowerOp::Lock,
        PowerOp::Sleep,
        PowerOp::Hibernate,
        PowerOp::DisplayOff,
        PowerOp::Restart,
        PowerOp::Shutdown,
        PowerOp::Logout,
    ] {
        let mut s = spec(&format!("power.{}", op.as_str()), action_title(op))
            .args(json!({
                "delay_s": "seconds (optional, schedules the action; cancel with power.cancel)",
                "require_idle_s": "seconds (optional): postpone 15 min at a time until the PC has been idle this long",
                "wake_at_ms": "epoch ms (optional, sleep/hibernate only): arm a wake timer first",
            }));
        if op.dangerous() {
            s = s.danger();
        }
        a.register(s, move |ctx, v| async move {
            let b: OpBody = args(v)?;
            run(&ctx, op, b.delay_s, b.extra()).await
        });
    }
    a.register(
        spec("power.set_plan", "Switch the OS power plan (Windows power scheme / Linux power profile)")
            .args(json!({"id": "plan GUID/profile id or name, from GET /power/plans"})),
        |ctx, v| async move {
            let b: PlanBody = args(v)?;
            set_plan(&ctx, &b.id).await
        },
    );
    a.register(spec("power.cancel", "Cancel a scheduled power action"), |ctx, _v| async move { Ok(cancel(&ctx).await) });
    a.register(
        spec("power.keep_awake", "Keep the PC awake (optionally for N minutes)")
            .args(json!({
                "enabled": "bool",
                "minutes": "number (optional)",
                "display": "bool: keep the screen on too",
                "until": "{kind:'process',app,title} | {kind:'job',job_id,app,title} (optional; replaces minutes)",
            })),
        |ctx, v| async move {
            let b: KeepAwakeBody = args(v)?;
            set_keep_awake(&ctx, b.enabled, b.minutes, b.display, b.until).await
        },
    );
}
