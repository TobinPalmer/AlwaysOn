//! Performance profiles (`/perf/profiles`): per-app and scheduled bundles of performance mode +
//! fan curve + GPU mode (Eco/Standard) + power-limits preset.
//!
//! Every 30 s (and after every change) the engine picks the profile that applies: a profile whose
//! app is running wins, then the first profile with a schedule block covering now (and, with
//! `when_mining`, only while a miner runs). When a profile takes over, the mode you had picked is
//! remembered (`base_mode`) and put back when nothing matches any more. A manual mode change while a
//! profile is in control pauses profiles for an hour (`override`); `POST /perf/profiles/override`
//! pauses them explicitly.
//!
//! A profile's curves and limits preset are applied to the hardware without being saved as the
//! mode's own settings, so the mode's saved curves/limits come back when the profile ends. Ultimate
//! (MUX) needs a restart, so profiles only switch between Eco and Standard, and never force Eco
//! while apps hold the dGPU.
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use ao_core::actions::spec;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::routing::{get, post, put};
use axum::Json;
use chrono::{Datelike, Local, TimeZone, Timelike};
use once_cell::sync::{Lazy, OnceCell};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::perf::{CurvePoint, GpuMode, PerfMode};
use crate::util::{args, blocking, load_json, save_json};

// ───────────────────────────── types ─────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ProfileApp {
    pub exe: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub icon_url: Option<String>,
}

/// Minutes from midnight; `end < start` wraps past midnight. `days`: 0 = Sunday; empty = every day.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Block {
    #[serde(default)]
    pub id: String,
    pub start: u32,
    pub end: u32,
    #[serde(default)]
    pub days: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Curves {
    pub cpu: Vec<[f64; 2]>,
    pub gpu: Vec<[f64; 2]>,
}

fn default_icon() -> String {
    "gauge".into()
}
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Profile {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_icon")]
    pub icon: String,
    pub mode: PerfMode,
    /// Fan-curve preset id (`quiet|balanced|cool|max`), `custom` (see `curves`) or null.
    #[serde(default)]
    pub curve: Option<String>,
    #[serde(default)]
    pub curves: Option<Curves>,
    #[serde(default)]
    pub gpu_mode: Option<GpuMode>,
    /// Power-limits preset (`quiet|stock|max`) or null.
    #[serde(default)]
    pub limits: Option<String>,
    #[serde(default)]
    pub apps: Vec<ProfileApp>,
    #[serde(default)]
    pub schedule: Vec<Block>,
    #[serde(default)]
    pub when_mining: bool,
    #[serde(default = "yes")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Override {
    pub until: i64,
    pub profile_id: Option<String>,
    pub mode: PerfMode,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Store {
    profiles: Vec<Profile>,
    seq: u64,
    /// The mode to go back to when the applied profile ends.
    base_mode: Option<PerfMode>,
    /// The profile currently in control.
    applied: Option<String>,
    #[serde(rename = "override")]
    ovr: Option<Override>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
struct Active {
    profile_id: Option<String>,
    source: Option<&'static str>,
    reason: Option<String>,
    until: Option<i64>,
}

static STORE: Lazy<Mutex<Store>> = Lazy::new(Default::default);
static STORE_PATH: OnceCell<PathBuf> = OnceCell::new();
static ACTIVE: Lazy<Mutex<Active>> = Lazy::new(Default::default);
/// Serializes engine passes and the endpoints that drive the hardware.
static ENGINE: Lazy<tokio::sync::Mutex<()>> = Lazy::new(|| tokio::sync::Mutex::new(()));
/// The applied profile was edited: apply it again on the next pass.
static REAPPLY: AtomicBool = AtomicBool::new(false);

fn with_store<R>(f: impl FnOnce(&mut Store) -> R) -> R {
    let mut s = STORE.lock();
    let r = f(&mut s);
    if let Some(p) = STORE_PATH.get() {
        save_json(p, &*s);
    }
    r
}

// ───────────────────────────── curve presets (same as web curve.ts) ─────────────────────────────

type Pairs = [(u8, u8); 8];
const CURVE_PRESETS: [(&str, Pairs, Pairs); 4] = [
    (
        "quiet",
        [(35, 0), (50, 0), (60, 12), (68, 22), (75, 32), (80, 40), (88, 58), (95, 80)],
        [(35, 0), (50, 0), (60, 14), (67, 24), (74, 34), (80, 42), (87, 60), (94, 82)],
    ),
    (
        "balanced",
        [(30, 0), (45, 10), (55, 22), (62, 33), (70, 45), (78, 58), (86, 72), (95, 90)],
        [(30, 0), (44, 12), (54, 24), (61, 35), (68, 47), (76, 60), (84, 75), (93, 92)],
    ),
    (
        "cool",
        [(30, 15), (40, 25), (50, 38), (58, 50), (65, 62), (72, 75), (80, 90), (88, 100)],
        [(30, 18), (40, 28), (50, 40), (57, 52), (64, 64), (71, 77), (79, 92), (87, 100)],
    ),
    (
        "max",
        [(20, 60), (30, 70), (40, 80), (50, 90), (60, 100), (70, 100), (80, 100), (90, 100)],
        [(20, 60), (30, 70), (40, 80), (50, 90), (60, 100), (70, 100), (80, 100), (90, 100)],
    ),
];

fn pairs(v: &[(u8, u8)]) -> Vec<CurvePoint> {
    v.iter().map(|&(temp, pct)| CurvePoint { temp, pct }).collect()
}

fn to_points(v: &[[f64; 2]]) -> Result<Vec<CurvePoint>, String> {
    v.iter()
        .map(|[t, p]| {
            let ok = |x: f64| x.is_finite() && (0.0..=255.0).contains(&x) && x.fract() == 0.0;
            if ok(*t) && ok(*p) {
                Ok(CurvePoint { temp: *t as u8, pct: *p as u8 })
            } else {
                Err(format!("invalid curve point [{t}, {p}]"))
            }
        })
        .collect()
}

type CurvePair = (Vec<CurvePoint>, Vec<CurvePoint>);

/// The (cpu, gpu) curves a profile asks for, if any.
fn profile_curves(p: &Profile) -> Result<Option<CurvePair>, String> {
    match p.curve.as_deref() {
        None => Ok(None),
        Some("custom") => {
            let c = p.curves.as_ref().ok_or("curve \"custom\" needs \"curves\": {cpu, gpu}")?;
            Ok(Some((to_points(&c.cpu)?, to_points(&c.gpu)?)))
        }
        Some(id) => CURVE_PRESETS
            .iter()
            .find(|(pid, _, _)| *pid == id)
            .map(|(_, c, g)| Some((pairs(c), pairs(g))))
            .ok_or_else(|| format!("unknown fan curve '{id}' (quiet|balanced|cool|max|custom)")),
    }
}

// ───────────────────────────── matching ─────────────────────────────

/// Is local `minute` (0-1439) on `day` (0 = Sunday) inside the block?
fn in_block(b: &Block, minute: u32, day: u32) -> bool {
    let on = |d: u32| b.days.is_empty() || b.days.contains(&d);
    if b.end > b.start {
        on(day) && minute >= b.start && minute < b.end
    } else {
        // Wraps past midnight: the part after midnight belongs to the previous day's block.
        (on(day) && minute >= b.start) || (on((day + 6) % 7) && minute < b.end)
    }
}

fn now_local() -> (u32, u32) {
    let n = Local::now();
    (n.hour() * 60 + n.minute(), n.weekday().num_days_from_sunday())
}

/// ms epoch when a block running now ends.
fn block_end_ms(b: &Block) -> Option<i64> {
    let now = Local::now();
    let end = now.date_naive().and_hms_opt(b.end / 60, b.end % 60, 0)?;
    let mut t = Local.from_local_datetime(&end).earliest()?;
    if t <= now {
        t += chrono::Duration::days(1);
    }
    Some(t.timestamp_millis())
}

fn fmt_minutes(m: u32) -> String {
    let (h, mm) = (m / 60, m % 60);
    let h12 = if h % 12 == 0 { 12 } else { h % 12 };
    format!("{h12}:{mm:02} {}", if h < 12 { "AM" } else { "PM" })
}

fn exe_key(s: &str) -> String {
    let base = s.rsplit(['\\', '/']).next().unwrap_or(s);
    crate::perfx::stem(base).to_ascii_lowercase()
}

/// The profile that should apply now (pure: given running process names and the time).
fn pick(profiles: &[Profile], running: &[String], mining: bool, minute: u32, day: u32) -> Option<(Profile, Active)> {
    let keys: Vec<String> = running.iter().map(|n| exe_key(n)).collect();
    for p in profiles.iter().filter(|p| p.enabled) {
        if let Some(a) = p.apps.iter().find(|a| keys.contains(&exe_key(&a.exe))) {
            let label = if a.name.trim().is_empty() { crate::perfx::stem(&a.exe) } else { a.name.clone() };
            let active =
                Active { profile_id: Some(p.id.clone()), source: Some("app"), reason: Some(format!("{label} is running")), until: None };
            return Some((p.clone(), active));
        }
    }
    for p in profiles.iter().filter(|p| p.enabled && (!p.when_mining || mining)) {
        if let Some(b) = p.schedule.iter().find(|b| in_block(b, minute, day)) {
            let reason = format!("Until {}{}", fmt_minutes(b.end), if p.when_mining { " · mining" } else { "" });
            let active = Active { profile_id: Some(p.id.clone()), source: Some("schedule"), reason: Some(reason), until: block_end_ms(b) };
            return Some((p.clone(), active));
        }
    }
    None
}

// ───────────────────────────── engine ─────────────────────────────

fn state_json(ctx: &Ctx) -> Value {
    let s = STORE.lock().clone();
    let active = ACTIVE.lock().clone();
    let base = match (&s.ovr, &s.applied) {
        (Some(o), _) => Some(o.mode),
        (None, Some(_)) => s.base_mode,
        (None, None) => crate::perf::current_mode_now(ctx),
    }
    .unwrap_or(PerfMode::Balanced);
    json!({
        "profiles": s.profiles,
        "active": active,
        "base_mode": base,
        "override": s.ovr,
    })
}

async fn publish(ctx: &Ctx) -> Value {
    let c = ctx.clone();
    let v = blocking(move || Ok(state_json(&c))).await.unwrap_or(Value::Null);
    ctx.hub().publish("perf.profiles", &v);
    v
}

async fn apply_profile(ctx: &Ctx, p: &Profile, why: &str) {
    crate::perfx::set_profile_limits(p.limits.as_deref());
    if let Err(e) = crate::perf::set_mode_auto(ctx, p.mode, why).await {
        tracing::warn!("profile {}: setting mode: {e}", p.name);
    }
    match profile_curves(p) {
        Ok(Some((cpu, gpu))) => {
            if let Err(e) = crate::perf::write_curves_temp(Some(cpu), Some(gpu)).await {
                tracing::warn!("profile {}: fan curves: {e}", p.name);
            }
        }
        Ok(None) => {}
        Err(e) => tracing::warn!("profile {}: {e}", p.name),
    }
    if let Some(g) = p.gpu_mode.filter(|g| *g != GpuMode::Ultimate) {
        if crate::perf::hw_caps().gpu_mode {
            // Never forced: if apps hold the dGPU, Eco waits until they close.
            let req = crate::perf::GpuReq { mode: Some(g), when_free: true, ..Default::default() };
            if let Err(e) = crate::perf::set_gpu_mode(ctx, req).await {
                tracing::info!("profile {}: GPU mode skipped: {}", p.name, e.message());
            }
        }
    }
}

async fn restore_base(ctx: &Ctx, mode: PerfMode, why: &str) {
    crate::perfx::set_profile_limits(None);
    if let Err(e) = crate::perf::set_mode_auto(ctx, mode, why).await {
        tracing::warn!("profiles: restoring {}: {e}", mode.as_str());
    }
}

/// One engine pass: expire the override, pick the profile, switch if needed.
async fn tick(ctx: &Ctx) {
    let _g = ENGINE.lock().await;
    let expired = with_store(|s| match &s.ovr {
        Some(o) if now_ms() >= o.until => {
            s.base_mode = Some(o.mode);
            s.ovr = None;
            true
        }
        _ => false,
    });
    if expired {
        ctx.timeline().info("perf", "Performance profiles resumed".to_string());
    }
    let (profiles, applied, ovr) = {
        let s = STORE.lock();
        (s.profiles.clone(), s.applied.clone(), s.ovr.clone())
    };
    let hit = if ovr.is_some() || profiles.iter().all(|p| !p.enabled) {
        None
    } else {
        let names = blocking(|| Ok(crate::processes::snapshot().unwrap_or_default().into_iter().map(|p| p.name).collect::<Vec<_>>()))
            .await
            .unwrap_or_default();
        let mining = names.iter().any(|n| crate::perfx::is_miner(n));
        let (minute, day) = now_local();
        pick(&profiles, &names, mining, minute, day)
    };
    match hit {
        Some((p, active)) => {
            let reapply = REAPPLY.swap(false, Ordering::SeqCst);
            if applied.as_deref() != Some(p.id.as_str()) || reapply {
                if applied.is_none() {
                    let c = ctx.clone();
                    let cur = blocking(move || Ok(crate::perf::current_mode_now(&c))).await.ok().flatten();
                    with_store(|s| s.base_mode = cur.or(s.base_mode));
                }
                with_store(|s| s.applied = Some(p.id.clone()));
                let why = format!("profile {}", p.name);
                apply_profile(ctx, &p, &why).await;
                if !reapply {
                    ctx.timeline().info("perf", format!("Profile {} on: {}", p.name, active.reason.clone().unwrap_or_default()));
                }
            }
            *ACTIVE.lock() = active;
        }
        None => {
            *ACTIVE.lock() = Active::default();
            if let Some(id) = applied {
                let (base, ovr) = with_store(|s| {
                    s.applied = None;
                    (s.base_mode, s.ovr.clone())
                });
                let name = profiles.iter().find(|p| p.id == id).map(|p| p.name.clone()).unwrap_or_else(|| "profile".into());
                if ovr.is_none() {
                    if let Some(m) = base {
                        restore_base(ctx, m, &format!("{name} ended")).await;
                    }
                }
                ctx.timeline().info("perf", format!("Profile {name} off"));
            }
        }
    }
}

/// Run a pass now (after a change), then publish.
fn kick(ctx: &Ctx) {
    let ctx = ctx.clone();
    tokio::spawn(async move {
        tick(&ctx).await;
        publish(&ctx).await;
    });
}

/// Called by `perf::set_mode` before a manual mode change: while a profile is in control (or
/// profiles are paused), the change pauses profiles for an hour (or keeps the running pause).
pub(crate) fn on_manual_mode(ctx: &Ctx, mode: PerfMode) {
    let changed = with_store(|s| {
        if s.applied.is_none() && s.ovr.is_none() {
            s.base_mode = Some(mode);
            return false;
        }
        let paused = s.ovr.as_ref().and_then(|o| o.profile_id.clone()).or_else(|| s.applied.clone());
        let until = s.ovr.as_ref().map(|o| o.until).unwrap_or_else(|| now_ms() + 60 * 60_000);
        s.ovr = Some(Override { until, profile_id: paused, mode });
        s.applied = None;
        true
    });
    if changed {
        crate::perfx::set_profile_limits(None);
        *ACTIVE.lock() = Active::default();
        let ctx = ctx.clone();
        tokio::spawn(async move {
            publish(&ctx).await;
        });
    }
}

// ───────────────────────────── CRUD ─────────────────────────────

fn validate(p: &mut Profile) -> Result<(), ApiError> {
    p.name = p.name.trim().to_string();
    if p.name.is_empty() {
        return Err(ApiError::bad("Give the profile a name"));
    }
    if p.name.chars().count() > 60 {
        return Err(ApiError::bad("Profile names are up to 60 characters"));
    }
    if p.gpu_mode == Some(GpuMode::Ultimate) {
        return Err(ApiError::bad("Ultimate needs a restart; profiles can switch between Eco and Standard"));
    }
    if let Some(l) = p.limits.as_deref() {
        if !matches!(l, "quiet" | "stock" | "max") {
            return Err(ApiError::bad(format!("unknown limits preset '{l}' (quiet|stock|max)")));
        }
    }
    if p.curve.as_deref() != Some("custom") {
        p.curves = None;
    }
    if let Some((cpu, gpu)) = profile_curves(p).map_err(ApiError::bad)? {
        crate::perf::validate_curve(&cpu).map_err(|e| ApiError::bad(format!("cpu curve: {e}")))?;
        crate::perf::validate_curve(&gpu).map_err(|e| ApiError::bad(format!("gpu curve: {e}")))?;
    }
    p.apps.retain(|a| !a.exe.trim().is_empty());
    for a in &mut p.apps {
        a.exe = a.exe.trim().to_string();
        if a.name.trim().is_empty() {
            a.name = crate::perfx::stem(&a.exe);
        }
    }
    let mut n = 0;
    for b in &mut p.schedule {
        if b.start >= 1440 || b.end >= 1440 {
            return Err(ApiError::bad("Time blocks use minutes from midnight (0-1439)"));
        }
        if b.start == b.end {
            return Err(ApiError::bad("A time block can't start and end at the same time"));
        }
        if b.days.iter().any(|d| *d > 6) {
            return Err(ApiError::bad("days are 0 (Sunday) to 6 (Saturday)"));
        }
        b.days.sort_unstable();
        b.days.dedup();
        n += 1;
        if b.id.trim().is_empty() {
            b.id = format!("b{n}-{}", now_ms() % 100_000);
        }
    }
    Ok(())
}

/// Overlay a JSON body on a base profile (PUT is partial).
fn merge(base: Option<&Profile>, body: Value) -> Result<Profile, ApiError> {
    let Value::Object(patch) = body else { return Err(ApiError::bad("expected a JSON object")) };
    let mut v = base.map(|b| serde_json::to_value(b).unwrap_or(json!({}))).unwrap_or(json!({}));
    if let Value::Object(m) = &mut v {
        for (k, val) in patch {
            if k != "id" {
                m.insert(k, val);
            }
        }
    }
    let mut p: Profile = serde_json::from_value(v).map_err(|e| ApiError::bad(format!("invalid profile: {e}")))?;
    validate(&mut p)?;
    Ok(p)
}

async fn get_profiles(State(ctx): State<Ctx>) -> Json<Value> {
    let c = ctx.clone();
    Json(blocking(move || Ok(state_json(&c))).await.unwrap_or(Value::Null))
}

async fn create(ctx: &Ctx, body: Value) -> Result<Value, ApiError> {
    let mut p = merge(None, body)?;
    let p = with_store(|s| {
        if s.profiles.len() >= 50 {
            return Err(ApiError::bad("Up to 50 profiles"));
        }
        s.seq += 1;
        p.id = format!("p{}", s.seq);
        s.profiles.push(p.clone());
        Ok(p)
    })?;
    ctx.timeline().info("perf", format!("Performance profile {} added", p.name));
    kick(ctx);
    Ok(json!(p))
}

async fn update(ctx: &Ctx, id: &str, body: Value) -> Result<Value, ApiError> {
    let cur = STORE.lock().profiles.iter().find(|p| p.id == id).cloned().ok_or_else(|| ApiError::NotFound("profile".into()))?;
    let mut p = merge(Some(&cur), body)?;
    p.id = cur.id.clone();
    let applied = with_store(|s| {
        if let Some(x) = s.profiles.iter_mut().find(|x| x.id == p.id) {
            *x = p.clone();
        }
        s.applied.as_deref() == Some(id)
    });
    if applied && p != cur {
        REAPPLY.store(true, Ordering::SeqCst);
    }
    kick(ctx);
    Ok(json!(p))
}

async fn remove(ctx: &Ctx, id: &str) -> Result<Value, ApiError> {
    let name = with_store(|s| {
        let i = s.profiles.iter().position(|p| p.id == id)?;
        Some(s.profiles.remove(i).name)
    })
    .ok_or_else(|| ApiError::NotFound("profile".into()))?;
    ctx.timeline().info("perf", format!("Performance profile {name} deleted"));
    kick(ctx);
    Ok(json!({ "ok": true }))
}

#[derive(Deserialize)]
struct OverrideBody {
    #[serde(default)]
    minutes: Option<f64>,
    #[serde(default)]
    mode: Option<String>,
}

async fn set_override(ctx: &Ctx, b: OverrideBody) -> Result<Value, ApiError> {
    let minutes = b.minutes.unwrap_or(60.0);
    if !minutes.is_finite() || !(1.0..=720.0).contains(&minutes) {
        return Err(ApiError::bad("Override for 1 minute to 12 hours (minutes 1-720)"));
    }
    let mode = match b.mode.as_deref().filter(|m| !m.trim().is_empty()) {
        Some(m) => Some(PerfMode::parse(m).ok_or_else(|| ApiError::bad(format!("unknown mode '{m}' (silent|balanced|turbo)")))?),
        None => None,
    };
    let _g = ENGINE.lock().await;
    let c = ctx.clone();
    let current = blocking(move || Ok(crate::perf::current_mode_now(&c))).await?;
    let (o, was_applied) = with_store(|s| {
        let paused = s.ovr.as_ref().and_then(|o| o.profile_id.clone()).or_else(|| s.applied.clone()).or_else(|| ACTIVE.lock().profile_id.clone());
        let m = mode.or(s.ovr.as_ref().map(|o| o.mode)).or(if s.applied.is_some() { s.base_mode } else { current }).unwrap_or(PerfMode::Balanced);
        let o = Override { until: now_ms() + (minutes * 60_000.0) as i64, profile_id: paused, mode: m };
        s.ovr = Some(o.clone());
        let was = s.applied.take().is_some();
        (o, was)
    });
    *ACTIVE.lock() = Active::default();
    if was_applied || Some(o.mode) != current {
        restore_base(ctx, o.mode, "profiles paused").await;
    }
    ctx.timeline().info("perf", format!("Performance profiles paused for {} min ({})", minutes.round(), o.mode.as_str()));
    drop(_g);
    Ok(publish(ctx).await)
}

async fn clear_override(ctx: &Ctx) -> Result<Value, ApiError> {
    let had = with_store(|s| match s.ovr.take() {
        Some(o) => {
            s.base_mode = Some(o.mode);
            true
        }
        None => false,
    });
    if had {
        ctx.timeline().info("perf", "Performance profiles resumed".to_string());
    }
    tick(ctx).await;
    Ok(publish(ctx).await)
}

async fn post_profile(State(ctx): State<Ctx>, Json(b): Json<Value>) -> ApiResult<Json<Value>> {
    Ok(Json(create(&ctx, b).await?))
}
async fn put_profile(State(ctx): State<Ctx>, Path(id): Path<String>, Json(b): Json<Value>) -> ApiResult<Json<Value>> {
    Ok(Json(update(&ctx, &id, b).await?))
}
async fn delete_profile(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    Ok(Json(remove(&ctx, &id).await?))
}
async fn post_override(State(ctx): State<Ctx>, Json(b): Json<OverrideBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_override(&ctx, b).await?))
}
async fn delete_override(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(clear_override(&ctx).await?))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/perf/profiles", get(get_profiles).post(post_profile))
        .route("/perf/profiles/override", post(post_override).delete(delete_override))
        .route("/perf/profiles/{id}", put(put_profile).delete(delete_profile))
}

pub fn start(ctx: &Ctx) {
    let path = ctx.paths().sub("system").join("perf-profiles.json");
    if let Some(s) = load_json::<Store>(&path) {
        *STORE.lock() = s;
    }
    let _ = STORE_PATH.set(path);
    let a = ctx.actions();
    a.register(
        spec("perf.pause_profiles", "Pause automatic performance profiles for a while (optionally switching mode)")
            .args(json!({"minutes": "1-720 (default 60)", "mode": "silent|balanced|turbo (optional)"})),
        |ctx, v| async move {
            let b: OverrideBody = args(v)?;
            set_override(&ctx, b).await
        },
    );
    a.register(spec("perf.resume_profiles", "Hand control back to the performance profiles now"), |ctx, _v| async move {
        clear_override(&ctx).await
    });
    let ctx = ctx.clone();
    tokio::spawn(async move {
        // Wait for perf to probe the hardware (and re-apply the saved mode) first.
        while !crate::perf::hw_caps().probed {
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
        // After a restart the applied profile is re-applied (the BIOS may have reset limits/curves).
        if STORE.lock().applied.is_some() {
            REAPPLY.store(true, Ordering::SeqCst);
        }
        let mut last = Value::Null;
        loop {
            tick(&ctx).await;
            let c = ctx.clone();
            let v = blocking(move || Ok(state_json(&c))).await.unwrap_or(Value::Null);
            if v != last {
                ctx.hub().publish("perf.profiles", &v);
                last = v;
            }
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(start: u32, end: u32, days: &[u32]) -> Block {
        Block { id: "b".into(), start, end, days: days.to_vec() }
    }

    fn prof(id: &str, apps: &[&str], schedule: Vec<Block>, when_mining: bool) -> Profile {
        Profile {
            id: id.into(),
            name: id.into(),
            icon: "gauge".into(),
            mode: PerfMode::Turbo,
            curve: None,
            curves: None,
            gpu_mode: None,
            limits: None,
            apps: apps.iter().map(|a| ProfileApp { exe: a.to_string(), name: String::new(), icon_url: None }).collect(),
            schedule,
            when_mining,
            enabled: true,
        }
    }

    #[test]
    fn blocks_and_wrapping() {
        let day = block(9 * 60, 17 * 60, &[1, 2, 3, 4, 5]);
        assert!(in_block(&day, 10 * 60, 1));
        assert!(!in_block(&day, 10 * 60, 0));
        assert!(!in_block(&day, 17 * 60, 1));
        let night = block(23 * 60, 7 * 60, &[5]); // Friday night
        assert!(in_block(&night, 23 * 60 + 30, 5));
        assert!(in_block(&night, 3 * 60, 6)); // early Saturday belongs to Friday's block
        assert!(!in_block(&night, 3 * 60, 5));
        let every = block(23 * 60, 7 * 60, &[]);
        assert!(in_block(&every, 0, 3));
    }

    #[test]
    fn apps_win_over_schedule_and_mining_gate() {
        let ps = vec![
            prof("night", &[], vec![block(0, 1439, &[])], false),
            prof("game", &["C:\\Games\\EldenRing.exe"], vec![], false),
            prof("mine", &[], vec![block(0, 1439, &[])], true),
        ];
        let (p, a) = pick(&ps, &["eldenring.exe".into()], false, 600, 2).unwrap();
        assert_eq!(p.id, "game");
        assert_eq!(a.source, Some("app"));
        let (p, a) = pick(&ps, &[], false, 600, 2).unwrap();
        assert_eq!(p.id, "night");
        assert_eq!(a.source, Some("schedule"));
        assert!(a.until.is_some());
        let ps2 = vec![ps[2].clone()];
        assert!(pick(&ps2, &[], false, 600, 2).is_none());
        assert_eq!(pick(&ps2, &[], true, 600, 2).unwrap().0.id, "mine");
    }

    #[test]
    fn validation_and_partial_merge() {
        assert!(merge(None, json!({"name": " ", "mode": "turbo"})).is_err());
        assert!(merge(None, json!({"name": "x", "mode": "warp"})).is_err());
        assert!(merge(None, json!({"name": "x", "mode": "turbo", "schedule": [{"start": 60, "end": 60}]})).is_err());
        assert!(merge(None, json!({"name": "x", "mode": "turbo", "gpu_mode": "ultimate"})).is_err());
        assert!(merge(None, json!({"name": "x", "mode": "turbo", "limits": "insane"})).is_err());
        let p = merge(None, json!({"name": " Gaming ", "mode": "turbo", "curve": "cool", "schedule": [{"start": 1380, "end": 420}]})).unwrap();
        assert_eq!(p.name, "Gaming");
        assert!(p.enabled);
        assert!(!p.schedule[0].id.is_empty());
        let q = merge(Some(&p), json!({"enabled": false, "id": "hack"})).unwrap();
        assert!(!q.enabled);
        assert_eq!(q.name, "Gaming");
        assert_eq!(q.curve.as_deref(), Some("cool"));
    }

    #[test]
    fn curve_presets_are_valid() {
        for (id, c, g) in CURVE_PRESETS {
            crate::perf::validate_curve(&pairs(&c)).unwrap_or_else(|e| panic!("{id} cpu: {e}"));
            crate::perf::validate_curve(&pairs(&g)).unwrap_or_else(|e| panic!("{id} gpu: {e}"));
        }
        let mut p = prof("c", &[], vec![], false);
        p.curve = Some("custom".into());
        assert!(profile_curves(&p).is_err());
    }

    #[test]
    fn time_format() {
        assert_eq!(fmt_minutes(0), "12:00 AM");
        assert_eq!(fmt_minutes(23 * 60 + 5), "11:05 PM");
        assert_eq!(fmt_minutes(12 * 60), "12:00 PM");
    }
}
