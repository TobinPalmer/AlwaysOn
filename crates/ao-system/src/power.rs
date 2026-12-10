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

struct Scheduled {
    op: PowerOp,
    at_ms: i64,
    /// Original delay and when it was scheduled, so clients can draw progress.
    delay_s: u64,
    scheduled_ms: i64,
    task: JoinHandle<()>,
}

struct Awake {
    _guard: KeepAwake,
    until_ms: Option<i64>,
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
}

fn state_json() -> Value {
    let s = STATE.lock();
    let now = now_ms();
    json!({
        "supported": platform::power_supported(),
        "actions": ["lock", "sleep", "hibernate", "restart", "shutdown", "logout", "display_off"],
        "scheduled": s.scheduled.as_ref().map(|x| ScheduledView {
            action: x.op,
            at_ms: x.at_ms,
            in_s: ((x.at_ms - now) / 1000).max(0),
            delay_s: x.delay_s,
            scheduled_ms: x.scheduled_ms,
        }),
        "keep_awake": match &s.awake {
            Some(a) => json!({ "active": true, "until_ms": a.until_ms, "display": a.display, "since_ms": a.since_ms }),
            None => json!({ "active": false, "until_ms": null, "display": false, "since_ms": null }),
        },
    })
}

fn publish(ctx: &Ctx) -> Value {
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

pub async fn run(ctx: &Ctx, op: PowerOp, delay_s: Option<u64>) -> Result<Value, ApiError> {
    if !platform::power_supported() {
        return Err(ApiError::unsupported("power control on this host"));
    }
    let delay = delay_s.unwrap_or(0);
    if delay > MAX_DELAY_S {
        return Err(ApiError::bad(format!("delay_s must be ≤ {MAX_DELAY_S}")));
    }
    if delay == 0 {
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
    let c = ctx.clone();
    let task = tokio::spawn(async move {
        // Warn one minute ahead for long delays.
        if delay > 120 {
            tokio::time::sleep(Duration::from_secs(delay - 60)).await;
            c.notify_desktop("AlwaysOn", &format!("{} in 1 minute (cancel from your phone)", label(op)));
            tokio::time::sleep(Duration::from_secs(60)).await;
        } else {
            tokio::time::sleep(Duration::from_secs(delay)).await;
        }
        STATE.lock().scheduled = None;
        publish(&c);
        let _ = execute(&c, op).await;
    });
    {
        let mut s = STATE.lock();
        if let Some(prev) = s.scheduled.take() {
            prev.task.abort();
        }
        s.scheduled = Some(Scheduled { op, at_ms, delay_s: delay, scheduled_ms: at_ms - (delay as i64) * 1000, task });
    }
    ctx.timeline().info("power", format!("{} scheduled in {}", label(op), fmt_delay(delay)));
    ctx.notify_desktop("AlwaysOn", &format!("{} scheduled in {}", label(op), fmt_delay(delay)));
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

pub fn set_keep_awake(ctx: &Ctx, enabled: bool, minutes: Option<u64>, display: bool) -> Result<Value, ApiError> {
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
    if let Some(m) = minutes {
        if m == 0 || m > MAX_KEEP_AWAKE_MIN {
            return Err(ApiError::bad(format!("minutes must be 1-{MAX_KEEP_AWAKE_MIN}")));
        }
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
    let timer = minutes.map(|m| {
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
    });
    STATE.lock().awake = Some(Awake { _guard: guard, until_ms, display, since_ms: now_ms(), timer, id });
    ctx.timeline().info(
        "power",
        match minutes {
            Some(m) => format!("Keep awake for {}", fmt_delay(m * 60)),
            None => "Keep awake on".to_string(),
        },
    );
    Ok(publish(ctx))
}

// ───────────────────────────── HTTP ─────────────────────────────

#[derive(Deserialize, Default)]
struct OpBody {
    delay_s: Option<u64>,
}

#[derive(Deserialize)]
struct KeepAwakeBody {
    enabled: bool,
    minutes: Option<u64>,
    #[serde(default)]
    display: bool,
}

async fn get_power() -> Json<Value> {
    Json(state_json())
}

async fn post_op(State(ctx): State<Ctx>, Path(op): Path<String>, body: Option<Json<OpBody>>) -> ApiResult<Json<Value>> {
    let delay = body.and_then(|b| b.0.delay_s);
    if op == "cancel" {
        return Ok(Json(cancel(&ctx).await));
    }
    if op == "keep-awake" || op == "keep_awake" {
        return Err(ApiError::bad("use POST /power/keep-awake with {enabled, minutes?, display?}"));
    }
    let op = PowerOp::parse(&op).ok_or_else(|| ApiError::bad(format!("unknown power action '{op}'")))?;
    Ok(Json(run(&ctx, op, delay).await?))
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
    Ok(Json(set_keep_awake(&ctx, b.enabled, b.minutes, b.display)?))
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
            .args(json!({"delay_s": "seconds (optional, schedules the action; cancel with power.cancel)"}));
        if op.dangerous() {
            s = s.danger();
        }
        a.register(s, move |ctx, v| async move {
            let b: OpBody = args(v)?;
            run(&ctx, op, b.delay_s).await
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
            .args(json!({"enabled": "bool", "minutes": "number (optional)", "display": "bool: keep the screen on too"})),
        |ctx, v| async move {
            let b: KeepAwakeBody = args(v)?;
            set_keep_awake(&ctx, b.enabled, b.minutes, b.display)
        },
    );
}
