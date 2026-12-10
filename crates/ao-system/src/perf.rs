//! Performance modes, fan curves, battery charge limit and GPU mode.
//!
//! On ASUS laptops this talks to the ATKACPI driver exactly like G-Helper (`DEVS`
//! PerformanceMode 0x00120075, fan curves 0x00110024/25, BatteryLimit 0x00120057, GPU Eco
//! 0x00090020). Elsewhere it falls back to the OS power mode (Windows power-mode overlay, Linux
//! `platform_profile`). Every write is validated first: bad fan curves can cook hardware.
use std::collections::BTreeMap;
use std::time::Duration;

use ao_core::actions::spec;
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Query, State};
use axum::routing::{get, post};
use axum::Json;
use once_cell::sync::Lazy;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::config::SystemConfig;
use crate::platform;
use crate::util::{args, blocking};

// ───────────────────────────── types ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PerfMode {
    Silent,
    Balanced,
    Turbo,
}

impl PerfMode {
    pub const ALL: [PerfMode; 3] = [PerfMode::Silent, PerfMode::Balanced, PerfMode::Turbo];

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s.trim().to_ascii_lowercase().as_str() {
            "silent" | "quiet" => Self::Silent,
            "balanced" | "normal" => Self::Balanced,
            "turbo" => Self::Turbo,
            _ => return None,
        })
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Silent => "silent",
            Self::Balanced => "balanced",
            Self::Turbo => "turbo",
        }
    }
    /// Value written to the ASUS PerformanceMode device.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn asus_id(self) -> u32 {
        match self {
            Self::Balanced => 0,
            Self::Turbo => 1,
            Self::Silent => 2,
        }
    }
    pub fn from_asus_id(v: u32) -> Option<Self> {
        Some(match v {
            0 => Self::Balanced,
            1 => Self::Turbo,
            2 => Self::Silent,
            _ => return None,
        })
    }
    /// Argument for reading the BIOS default fan curve (ASUS swaps turbo/silent here).
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn curve_arg(self) -> u32 {
        match self {
            Self::Balanced => 0,
            Self::Turbo => 2,
            Self::Silent => 1,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fan {
    Cpu,
    Gpu,
}

impl Fan {
    pub fn as_str(self) -> &'static str {
        match self {
            Fan::Cpu => "cpu",
            Fan::Gpu => "gpu",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CurvePoint {
    /// °C
    pub temp: u8,
    /// Fan duty 0-100 %.
    pub pct: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GpuMode {
    /// dGPU powered off.
    Eco,
    /// Optimus (hybrid).
    Standard,
    /// MUX switched to the dGPU (change needs a reboot; not switchable here).
    Ultimate,
}

pub const CURVE_POINTS: usize = 8;
pub const CURVE_MIN_TEMP: u8 = 20;
pub const CURVE_MAX_TEMP: u8 = 100;
/// The hottest point must spin the fan at least this fast.
pub const CURVE_MIN_LAST_PCT: u8 = 50;
/// Any point at or above `CURVE_HOT_TEMP` must be at least `CURVE_HOT_MIN_PCT`.
pub const CURVE_HOT_TEMP: u8 = 80;
pub const CURVE_HOT_MIN_PCT: u8 = 40;
pub const CHARGE_LIMIT_MIN: u8 = 20;
pub const CHARGE_LIMIT_MAX: u8 = 100;

/// Validate a user fan curve. Rules: exactly 8 points; temperatures strictly increasing within
/// 20-100 °C; duty 0-100 % and never decreasing; safety floors so the fan always ramps up when hot.
pub fn validate_curve(points: &[CurvePoint]) -> Result<(), String> {
    if points.len() != CURVE_POINTS {
        return Err(format!("a fan curve needs exactly {CURVE_POINTS} points (got {})", points.len()));
    }
    for (i, p) in points.iter().enumerate() {
        if !(CURVE_MIN_TEMP..=CURVE_MAX_TEMP).contains(&p.temp) {
            return Err(format!("point {}: temperature {} °C outside {CURVE_MIN_TEMP}-{CURVE_MAX_TEMP} °C", i + 1, p.temp));
        }
        if p.pct > 100 {
            return Err(format!("point {}: fan {} % above 100 %", i + 1, p.pct));
        }
        if i > 0 {
            let prev = points[i - 1];
            if p.temp <= prev.temp {
                return Err(format!("point {}: temperatures must strictly increase ({} °C after {} °C)", i + 1, p.temp, prev.temp));
            }
            if p.pct < prev.pct {
                return Err(format!("point {}: fan speed must not decrease ({} % after {} %)", i + 1, p.pct, prev.pct));
            }
        }
        if p.temp >= CURVE_HOT_TEMP && p.pct < CURVE_HOT_MIN_PCT {
            return Err(format!(
                "point {}: at {} °C the fan must run at least {CURVE_HOT_MIN_PCT} % (safety floor)",
                i + 1,
                p.temp
            ));
        }
    }
    let last = points[CURVE_POINTS - 1];
    if last.pct < CURVE_MIN_LAST_PCT {
        return Err(format!("the hottest point must run the fan at least {CURVE_MIN_LAST_PCT} % (safety floor)"));
    }
    Ok(())
}

/// ASUS wire format: 8 temperatures followed by 8 duty percentages.
pub fn encode_curve(points: &[CurvePoint]) -> [u8; 16] {
    let mut b = [0u8; 16];
    for (i, p) in points.iter().take(CURVE_POINTS).enumerate() {
        b[i] = p.temp;
        b[i + CURVE_POINTS] = p.pct.min(100);
    }
    b
}

/// Decode a BIOS curve; `None` for empty/garbage buffers (unsupported device).
pub fn decode_curve(b: &[u8]) -> Option<Vec<CurvePoint>> {
    if b.len() < 16 || b[..16].iter().all(|x| *x == 0) {
        return None;
    }
    let pts: Vec<CurvePoint> = (0..CURVE_POINTS).map(|i| CurvePoint { temp: b[i], pct: b[i + CURVE_POINTS] }).collect();
    let sane = pts.iter().all(|p| p.temp <= 120 && p.pct <= 100) && pts.windows(2).all(|w| w[1].temp >= w[0].temp);
    sane.then_some(pts)
}

pub fn validate_charge_limit(limit: i64) -> Result<u8, String> {
    if !(CHARGE_LIMIT_MIN as i64..=CHARGE_LIMIT_MAX as i64).contains(&limit) {
        return Err(format!("charge limit must be {CHARGE_LIMIT_MIN}-{CHARGE_LIMIT_MAX} %"));
    }
    Ok(limit as u8)
}

// ───────────────────────────── state ─────────────────────────────

#[derive(Debug, Clone, Default, Serialize)]
pub struct HwCaps {
    pub asus: bool,
    pub os_power_mode: bool,
    pub fan_curves: bool,
    pub charge_limit: bool,
    pub gpu_mode: bool,
    pub probed: bool,
}

static HW: Lazy<RwLock<HwCaps>> = Lazy::new(Default::default);
/// Serializes hardware writes.
static WRITE_LOCK: Lazy<tokio::sync::Mutex<()>> = Lazy::new(|| tokio::sync::Mutex::new(()));

fn cfg(ctx: &Ctx) -> SystemConfig {
    ctx.module_config::<SystemConfig>(crate::config::SECTION)
}

fn save_cfg(ctx: &Ctx, f: impl FnOnce(&mut SystemConfig)) -> Result<(), ApiError> {
    let mut c = cfg(ctx);
    f(&mut c);
    ctx.save_module_config(crate::config::SECTION, &c).map_err(ApiError::Internal)
}

fn current_mode(ctx: &Ctx, hw: &HwCaps) -> (Option<PerfMode>, &'static str) {
    if hw.asus {
        if let Some(m) = cfg(ctx).perf.mode {
            return (Some(m), "alwayson");
        }
        // Some BIOSes report the active mode in DSTS; only trust a well-formed reply.
        if let Some(raw) = platform::hw_read_mode_raw() {
            if raw & 0x10000 != 0 {
                if let Some(m) = PerfMode::from_asus_id(raw & 0xFF) {
                    return (Some(m), "bios");
                }
            }
        }
        // Many Zephyrus BIOSes don't report the mode; Armoury Crate keeps the Windows power-mode
        // overlay in sync with it, so that's the best remaining signal.
        if hw.os_power_mode {
            if let Some(m) = platform::os_power_mode() {
                return (Some(m), "os");
            }
        }
        return (None, "unknown");
    }
    if hw.os_power_mode {
        return (platform::os_power_mode(), "os");
    }
    (None, "unknown")
}

fn curve_json(custom: Option<&Vec<CurvePoint>>, default: Option<Vec<CurvePoint>>) -> Value {
    json!({
        "points": custom.cloned().or_else(|| default.clone()),
        "custom": custom.is_some(),
        "default": default,
    })
}

/// Blocking: builds the `perf` topic payload.
fn build_state(ctx: &Ctx) -> Value {
    let hw = HW.read().clone();
    let c = cfg(ctx);
    let (mode, mode_source) = current_mode(ctx, &hw);
    let backend = if hw.asus {
        Some("asus")
    } else if hw.os_power_mode {
        Some(if cfg!(windows) { "windows_power_mode" } else { "platform_profile" })
    } else {
        None
    };
    let curves = if hw.fan_curves {
        mode.map(|m| {
            let mc = c.perf.curves.get(m.as_str()).cloned().unwrap_or_default();
            json!({
                "mode": m,
                "cpu": curve_json(mc.cpu.as_ref(), platform::hw_read_curve(Fan::Cpu, m).and_then(|b| decode_curve(&b))),
                "gpu": curve_json(mc.gpu.as_ref(), platform::hw_read_curve(Fan::Gpu, m).and_then(|b| decode_curve(&b))),
            })
        })
    } else {
        None
    };
    let charge_limit = if hw.charge_limit { c.perf.charge_limit.or_else(platform::hw_charge_limit) } else { None };
    let gpu_mode = if hw.gpu_mode { platform::hw_gpu_mode() } else { None };
    let custom_modes: Vec<&String> =
        c.perf.curves.iter().filter(|(_, v)| v.cpu.is_some() || v.gpu.is_some()).map(|(k, _)| k).collect();
    json!({
        "mode": mode,
        "mode_source": mode_source,
        "modes": if backend.is_some() { PerfMode::ALL.to_vec() } else { vec![] },
        "backend": backend,
        "os_power_mode": if hw.os_power_mode { platform::os_power_mode() } else { None },
        "charge_limit": charge_limit,
        "charge_limit_supported": hw.charge_limit,
        "charge_limit_range": [CHARGE_LIMIT_MIN, CHARGE_LIMIT_MAX],
        "charge_once": crate::battery_care::once_state(),
        "gpu_mode": gpu_mode,
        "gpu_mode_supported": hw.gpu_mode,
        "fan_curves_supported": hw.fan_curves,
        "curves": curves,
        "custom_curve_modes": custom_modes,
        "sync_windows_power_mode": c.perf.sync_windows_power_mode,
    })
}

pub async fn publish(ctx: &Ctx) -> Value {
    let c = ctx.clone();
    let v = blocking(move || Ok(build_state(&c))).await.unwrap_or(Value::Null);
    ctx.hub().publish("perf", &v);
    v
}

fn probe() -> HwCaps {
    let asus = platform::asus_present();
    let fan_curves = asus && platform::hw_read_curve(Fan::Cpu, PerfMode::Balanced).and_then(|b| decode_curve(&b)).is_some();
    HwCaps {
        asus,
        os_power_mode: platform::os_power_mode_supported(),
        fan_curves,
        charge_limit: platform::charge_limit_supported() && crate::battery::read().is_some(),
        gpu_mode: asus && platform::hw_gpu_mode().is_some(),
        probed: true,
    }
}

// ───────────────────────────── operations ─────────────────────────────

async fn apply_custom_curves(ctx: &Ctx, mode: PerfMode) -> Result<Vec<Fan>, ApiError> {
    if !HW.read().fan_curves {
        return Ok(vec![]);
    }
    let mc = cfg(ctx).perf.curves.get(mode.as_str()).cloned().unwrap_or_default();
    let mut applied = vec![];
    for (fan, pts) in [(Fan::Cpu, mc.cpu), (Fan::Gpu, mc.gpu)] {
        let Some(pts) = pts else { continue };
        // Re-validate persisted curves (config may have been hand-edited).
        if let Err(e) = validate_curve(&pts) {
            tracing::warn!("skipping invalid saved {} curve for {}: {e}", fan.as_str(), mode.as_str());
            continue;
        }
        let bytes = encode_curve(&pts);
        blocking(move || platform::hw_write_curve(fan, &bytes)).await?;
        applied.push(fan);
    }
    Ok(applied)
}

/// Set the hardware mode (+ Windows power mode overlay) and re-apply custom curves for it.
async fn apply_mode(ctx: &Ctx, mode: PerfMode) -> Result<(), ApiError> {
    let hw = HW.read().clone();
    let sync = cfg(ctx).perf.sync_windows_power_mode;
    if hw.asus {
        blocking(move || platform::hw_set_mode(mode)).await?;
        if sync && hw.os_power_mode {
            if let Err(e) = blocking(move || platform::set_os_power_mode(mode)).await {
                tracing::warn!("power mode overlay: {e}");
            }
        }
        if hw.fan_curves {
            // The BIOS loads the mode's default curves; give it a moment before overriding.
            tokio::time::sleep(Duration::from_millis(1000)).await;
            apply_custom_curves(ctx, mode).await?;
        }
        Ok(())
    } else if hw.os_power_mode {
        blocking(move || platform::set_os_power_mode(mode)).await
    } else {
        Err(ApiError::unsupported("performance modes"))
    }
}

pub async fn set_mode(ctx: &Ctx, mode: PerfMode) -> Result<Value, ApiError> {
    let _g = WRITE_LOCK.lock().await;
    apply_mode(ctx, mode).await?;
    save_cfg(ctx, |c| c.perf.mode = Some(mode))?;
    ctx.timeline().info("perf", format!("Performance mode: {}", mode.as_str()));
    drop(_g);
    Ok(publish(ctx).await)
}

pub async fn set_charge_limit(ctx: &Ctx, limit: i64) -> Result<Value, ApiError> {
    let limit = validate_charge_limit(limit).map_err(ApiError::bad)?;
    write_charge_limit(ctx, limit, None).await?;
    // A hand-picked limit ends "charge to 100% once".
    crate::battery_care::on_manual_limit(ctx);
    Ok(publish(ctx).await)
}

/// Write + persist the charge limit (no publish). `note` overrides the timeline line.
pub(crate) async fn write_charge_limit(ctx: &Ctx, limit: u8, note: Option<String>) -> Result<(), ApiError> {
    if !HW.read().charge_limit {
        return Err(ApiError::unsupported("battery charge limit"));
    }
    let _g = WRITE_LOCK.lock().await;
    blocking(move || platform::hw_set_charge_limit(limit)).await?;
    save_cfg(ctx, |c| c.perf.charge_limit = Some(limit))?;
    ctx.timeline().info("perf", note.unwrap_or_else(|| format!("Battery charge limit: {limit}%")));
    Ok(())
}

pub(crate) fn charge_limit_ok() -> bool {
    HW.read().charge_limit
}

/// The limit AlwaysOn set (or the hardware reports), when charge limits are supported.
pub(crate) fn current_charge_limit(ctx: &Ctx) -> Option<u8> {
    if !HW.read().charge_limit {
        return None;
    }
    cfg(ctx).perf.charge_limit.or_else(platform::hw_charge_limit)
}

fn resolve_mode(ctx: &Ctx, mode: Option<&str>) -> Result<PerfMode, ApiError> {
    match mode {
        Some(m) => PerfMode::parse(m).ok_or_else(|| ApiError::bad(format!("unknown mode '{m}' (silent|balanced|turbo)"))),
        None => current_mode(ctx, &HW.read().clone())
            .0
            .ok_or_else(|| ApiError::bad("current mode unknown; pass \"mode\" explicitly")),
    }
}

pub async fn set_fan_curve(ctx: &Ctx, mode: Option<&str>, fan: Fan, points: Vec<CurvePoint>) -> Result<Value, ApiError> {
    if !HW.read().fan_curves {
        return Err(ApiError::unsupported("custom fan curves"));
    }
    validate_curve(&points).map_err(ApiError::bad)?;
    let mode = resolve_mode(ctx, mode)?;
    let _g = WRITE_LOCK.lock().await;
    let active = current_mode(ctx, &HW.read().clone()).0 == Some(mode);
    if active {
        let bytes = encode_curve(&points);
        blocking(move || platform::hw_write_curve(fan, &bytes)).await?;
    }
    save_cfg(ctx, |c| {
        let e = c.perf.curves.entry(mode.as_str().to_string()).or_default();
        match fan {
            Fan::Cpu => e.cpu = Some(points.clone()),
            Fan::Gpu => e.gpu = Some(points.clone()),
        }
    })?;
    ctx.timeline().info("perf", format!("Custom {} fan curve saved for {}", fan.as_str().to_uppercase(), mode.as_str()));
    drop(_g);
    let mut v = publish(ctx).await;
    v["applied"] = json!(active);
    Ok(v)
}

pub async fn reset_fan_curve(ctx: &Ctx, mode: Option<&str>, fan: Option<Fan>) -> Result<Value, ApiError> {
    if !HW.read().fan_curves {
        return Err(ApiError::unsupported("custom fan curves"));
    }
    let mode = resolve_mode(ctx, mode)?;
    let _g = WRITE_LOCK.lock().await;
    save_cfg(ctx, |c| {
        if let Some(e) = c.perf.curves.get_mut(mode.as_str()) {
            match fan {
                Some(Fan::Cpu) => e.cpu = None,
                Some(Fan::Gpu) => e.gpu = None,
                None => {
                    e.cpu = None;
                    e.gpu = None;
                }
            }
        }
        c.perf.curves.retain(|_, v| v.cpu.is_some() || v.gpu.is_some());
    })?;
    if current_mode(ctx, &HW.read().clone()).0 == Some(mode) {
        // Re-selecting the mode makes the BIOS reload its default curves; the remaining custom
        // curve (if any) is re-applied by apply_mode.
        apply_mode(ctx, mode).await?;
    }
    ctx.timeline().info(
        "perf",
        format!("{} fan curve reset to default for {}", fan.map(|f| f.as_str().to_uppercase()).unwrap_or_else(|| "All".into()), mode.as_str()),
    );
    drop(_g);
    Ok(publish(ctx).await)
}

pub async fn set_gpu_mode(ctx: &Ctx, target: GpuMode, force: bool) -> Result<Value, ApiError> {
    if !HW.read().gpu_mode {
        return Err(ApiError::unsupported("GPU mode switching"));
    }
    let _g = WRITE_LOCK.lock().await;
    let current = blocking(|| platform::hw_gpu_mode().ok_or_else(|| ApiError::unsupported("GPU mode"))).await?;
    if target == GpuMode::Ultimate {
        return Err(ApiError::bad("Ultimate (MUX) mode needs a reboot; change it in Armoury Crate / G-Helper"));
    }
    if current == GpuMode::Ultimate {
        return Err(ApiError::Conflict("GPU is in Ultimate (MUX) mode; switch to Standard in Armoury Crate / G-Helper first".into()));
    }
    if current == target {
        drop(_g);
        return Ok(publish(ctx).await);
    }
    if target == GpuMode::Eco && !force {
        let pids = blocking(|| Ok(crate::gpu::gpu_pids())).await?;
        if !pids.is_empty() {
            let names = crate::processes::names_for(&pids);
            return Err(ApiError::Conflict(format!(
                "apps are using the dGPU ({}); close them or pass force=true (they may crash)",
                names.join(", ")
            )));
        }
    }
    let eco = target == GpuMode::Eco;
    blocking(move || platform::hw_set_gpu_eco(eco)).await?;
    ctx.timeline().info("perf", format!("GPU mode: {}", if eco { "Eco (dGPU off)" } else { "Standard" }));
    drop(_g);
    Ok(publish(ctx).await)
}

// ───────────────────────────── HTTP ─────────────────────────────

#[derive(Deserialize)]
struct ModeBody {
    mode: String,
}
#[derive(Deserialize)]
struct LimitBody {
    limit: i64,
}
/// A curve point as `{temp, pct}` or `[temp, pct]`.
#[derive(Deserialize)]
#[serde(untagged)]
enum PointIn {
    Pair(f64, f64),
    Obj { temp: f64, pct: f64 },
}

fn to_points(v: Vec<PointIn>) -> Result<Vec<CurvePoint>, ApiError> {
    let b = |x: f64, what: &str| -> Result<u8, ApiError> {
        if !x.is_finite() || x < 0.0 || x > 255.0 || x.fract() != 0.0 {
            return Err(ApiError::bad(format!("invalid {what} value {x}")));
        }
        Ok(x as u8)
    };
    v.into_iter()
        .map(|p| {
            let (t, c) = match p {
                PointIn::Pair(t, c) => (t, c),
                PointIn::Obj { temp, pct } => (temp, pct),
            };
            Ok(CurvePoint { temp: b(t, "temp")?, pct: b(c, "pct")? })
        })
        .collect()
}

/// `{fan, points, mode?}` and/or `{cpu: [...], gpu: [...], mode?}`.
#[derive(Deserialize)]
struct CurveBody {
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    fan: Option<Fan>,
    #[serde(default)]
    points: Option<Vec<PointIn>>,
    #[serde(default)]
    cpu: Option<Vec<PointIn>>,
    #[serde(default)]
    gpu: Option<Vec<PointIn>>,
}

/// Validates every curve in the body before writing any of them.
async fn set_curves_from(ctx: &Ctx, b: CurveBody) -> Result<Value, ApiError> {
    let mut todo: Vec<(Fan, Vec<CurvePoint>)> = Vec::new();
    match (b.fan, b.points) {
        (Some(f), Some(p)) => todo.push((f, to_points(p)?)),
        (None, None) => {}
        _ => return Err(ApiError::bad("\"fan\" and \"points\" must be given together")),
    }
    if let Some(p) = b.cpu {
        todo.push((Fan::Cpu, to_points(p)?));
    }
    if let Some(p) = b.gpu {
        todo.push((Fan::Gpu, to_points(p)?));
    }
    if todo.is_empty() {
        return Err(ApiError::bad("no curve given: pass {fan, points} or {cpu, gpu}"));
    }
    for (f, p) in &todo {
        validate_curve(p).map_err(|e| ApiError::bad(format!("{} curve: {e}", f.as_str())))?;
    }
    let mut last = Value::Null;
    for (f, p) in todo {
        last = set_fan_curve(ctx, b.mode.as_deref(), f, p).await?;
    }
    Ok(last)
}
#[derive(Deserialize)]
struct ResetBody {
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    fan: Option<String>,
}
#[derive(Deserialize)]
struct GpuBody {
    mode: GpuMode,
    #[serde(default)]
    force: bool,
}
#[derive(Deserialize)]
struct CurvesQuery {
    mode: Option<String>,
}

fn parse_mode(s: &str) -> Result<PerfMode, ApiError> {
    PerfMode::parse(s).ok_or_else(|| ApiError::bad(format!("unknown mode '{s}' (silent|balanced|turbo)")))
}

fn parse_fan_opt(s: Option<&str>) -> Result<Option<Fan>, ApiError> {
    match s.map(|s| s.to_ascii_lowercase()) {
        None => Ok(None),
        Some(s) if s == "all" => Ok(None),
        Some(s) if s == "cpu" => Ok(Some(Fan::Cpu)),
        Some(s) if s == "gpu" => Ok(Some(Fan::Gpu)),
        Some(s) => Err(ApiError::bad(format!("unknown fan '{s}' (cpu|gpu|all)"))),
    }
}

async fn get_perf(State(ctx): State<Ctx>) -> Json<Value> {
    Json(publish(&ctx).await)
}

async fn post_mode(State(ctx): State<Ctx>, Json(b): Json<ModeBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_mode(&ctx, parse_mode(&b.mode)?).await?))
}

async fn post_charge(State(ctx): State<Ctx>, Json(b): Json<LimitBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_charge_limit(&ctx, b.limit).await?))
}

async fn get_curves(State(ctx): State<Ctx>, Query(q): Query<CurvesQuery>) -> ApiResult<Json<Value>> {
    if !HW.read().fan_curves {
        return Err(ApiError::unsupported("custom fan curves"));
    }
    let mode = resolve_mode(&ctx, q.mode.as_deref())?;
    let c = cfg(&ctx);
    let v = blocking(move || {
        let mc = c.perf.curves.get(mode.as_str()).cloned().unwrap_or_default();
        Ok(json!({
            "mode": mode,
            "cpu": curve_json(mc.cpu.as_ref(), platform::hw_read_curve(Fan::Cpu, mode).and_then(|b| decode_curve(&b))),
            "gpu": curve_json(mc.gpu.as_ref(), platform::hw_read_curve(Fan::Gpu, mode).and_then(|b| decode_curve(&b))),
            "limits": {
                "points": CURVE_POINTS, "min_temp": CURVE_MIN_TEMP, "max_temp": CURVE_MAX_TEMP,
                "min_last_pct": CURVE_MIN_LAST_PCT, "hot_temp": CURVE_HOT_TEMP, "hot_min_pct": CURVE_HOT_MIN_PCT,
            },
        }))
    })
    .await?;
    Ok(Json(v))
}

async fn post_curve(State(ctx): State<Ctx>, Json(b): Json<CurveBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_curves_from(&ctx, b).await?))
}

async fn post_reset(State(ctx): State<Ctx>, Json(b): Json<ResetBody>) -> ApiResult<Json<Value>> {
    let fan = parse_fan_opt(b.fan.as_deref())?;
    Ok(Json(reset_fan_curve(&ctx, b.mode.as_deref(), fan).await?))
}

async fn post_gpu(State(ctx): State<Ctx>, Json(b): Json<GpuBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_gpu_mode(&ctx, b.mode, b.force).await?))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/perf", get(get_perf))
        .route("/perf/mode", post(post_mode))
        .route("/perf/charge-limit", post(post_charge))
        .route("/perf/curves", get(get_curves).post(post_curve))
        .route("/perf/curves/reset", post(post_reset))
        .route("/perf/gpu-mode", post(post_gpu))
}

// ───────────────────────────── start ─────────────────────────────

fn set_caps(ctx: &Ctx, hw: &HwCaps) {
    ctx.set_cap("perf", hw.asus || hw.os_power_mode);
    ctx.set_cap("fan_curves", hw.fan_curves);
    ctx.set_cap("charge_limit", hw.charge_limit);
    ctx.set_cap("gpu_mode", hw.gpu_mode);
}

pub fn start(ctx: &Ctx) {
    set_caps(ctx, &HwCaps::default());
    register_actions(ctx);
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let hw = tokio::task::spawn_blocking(probe).await.unwrap_or_default();
        tracing::info!("perf: {hw:?}");
        *HW.write() = hw.clone();
        set_caps(&ctx, &hw);

        // Re-apply what the user chose through AlwaysOn (like G-Helper does on startup).
        let c = cfg(&ctx);
        if c.perf.apply_on_start {
            if let (true, Some(m)) = (hw.asus, c.perf.mode) {
                let _g = WRITE_LOCK.lock().await;
                if let Err(e) = apply_mode(&ctx, m).await {
                    tracing::warn!("re-applying perf mode failed: {e}");
                }
            }
            if let (true, Some(l)) = (hw.charge_limit, c.perf.charge_limit) {
                if let Err(e) = blocking(move || platform::hw_set_charge_limit(l)).await {
                    tracing::warn!("re-applying charge limit failed: {e}");
                }
            }
        }

        // Publish now and whenever something changes externally (Fn+F5, Windows settings…).
        let mut last = Value::Null;
        loop {
            let v = {
                let c2 = ctx.clone();
                blocking(move || Ok(build_state(&c2))).await.unwrap_or(Value::Null)
            };
            if v != last {
                ctx.hub().publish("perf", &v);
                last = v;
            }
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    });
}

fn register_actions(ctx: &Ctx) {
    let a = ctx.actions();
    a.register(
        spec("perf.set_mode", "Set the performance mode (silent, balanced or turbo)").args(json!({"mode": "silent|balanced|turbo"})),
        |ctx, v| async move {
            #[derive(Deserialize)]
            struct A {
                mode: String,
            }
            let a: A = args(v)?;
            set_mode(&ctx, parse_mode(&a.mode)?).await
        },
    );
    a.register(
        spec("perf.set_charge_limit", "Set the battery charge limit").args(json!({"limit": "20-100 (%)"})),
        |ctx, v| async move {
            let a: LimitBody = args(v)?;
            set_charge_limit(&ctx, a.limit).await
        },
    );
    a.register(
        spec("perf.set_fan_curve", "Set a custom fan curve for a performance mode")
            .args(json!({
                "cpu": "8 x [temp_c, pct] (optional): temp 20-100 strictly increasing, pct 0-100 non-decreasing, >=40% at >=80°C, last >=50%",
                "gpu": "8 x [temp_c, pct] (optional, same rules)",
                "mode": "silent|balanced|turbo (optional, defaults to current)",
                "fan": "cpu|gpu (alternative form, with points: 8 x {temp, pct})"
            }))
            .danger(),
        |ctx, v| async move {
            let a: CurveBody = args(v)?;
            set_curves_from(&ctx, a).await
        },
    );
    a.register(
        spec("perf.reset_fan_curve", "Reset fan curves to the BIOS default")
            .args(json!({"fan": "cpu|gpu|all (optional)", "mode": "silent|balanced|turbo (optional)"})),
        |ctx, v| async move {
            let a: ResetBody = args(v)?;
            let fan = parse_fan_opt(a.fan.as_deref())?;
            reset_fan_curve(&ctx, a.mode.as_deref(), fan).await
        },
    );
    a.register(
        spec("perf.set_gpu_mode", "Switch the dGPU between Eco (off) and Standard")
            .args(json!({"mode": "eco|standard", "force": "bool (switch even if apps use the dGPU)"}))
            .danger(),
        |ctx, v| async move {
            let a: GpuBody = args(v)?;
            set_gpu_mode(&ctx, a.mode, a.force).await
        },
    );
}

// Keep the BTreeMap import used by config types in docs/tests.
#[allow(dead_code)]
type CurveMap = BTreeMap<String, crate::config::ModeCurves>;

#[cfg(test)]
mod tests {
    use super::*;

    fn pts(v: &[(u8, u8)]) -> Vec<CurvePoint> {
        v.iter().map(|(t, p)| CurvePoint { temp: *t, pct: *p }).collect()
    }

    fn good() -> Vec<CurvePoint> {
        pts(&[(30, 0), (40, 10), (50, 20), (60, 35), (70, 45), (80, 60), (90, 80), (100, 100)])
    }

    #[test]
    fn accepts_valid_curve() {
        assert!(validate_curve(&good()).is_ok());
    }

    #[test]
    fn curve_body_forms() {
        let b: CurveBody = serde_json::from_value(json!({
            "cpu": [[30, 0], [40, 10], [50, 20], [60, 35], [70, 45], [80, 60], [90, 80], [100, 100]],
            "gpu": [{"temp": 30, "pct": 0}, [40.0, 10]],
        }))
        .unwrap();
        assert!(b.fan.is_none() && b.points.is_none());
        assert_eq!(to_points(b.cpu.unwrap()).unwrap(), good());
        assert_eq!(to_points(b.gpu.unwrap()).unwrap(), pts(&[(30, 0), (40, 10)]));
        let b: CurveBody = serde_json::from_value(json!({"fan": "gpu", "points": [{"temp": 30, "pct": 5}]})).unwrap();
        assert_eq!(b.fan, Some(Fan::Gpu));
        assert!(to_points(vec![PointIn::Pair(45.5, 10.0)]).is_err());
        assert!(to_points(vec![PointIn::Pair(-1.0, 10.0)]).is_err());
        assert!(to_points(vec![PointIn::Obj { temp: 50.0, pct: 300.0 }]).is_err());
    }

    #[test]
    fn rejects_wrong_point_count() {
        assert!(validate_curve(&good()[..7]).is_err());
        let mut v = good();
        v.push(CurvePoint { temp: 101, pct: 100 });
        assert!(validate_curve(&v).is_err());
    }

    #[test]
    fn rejects_non_monotonic() {
        let mut v = good();
        v[3].temp = 50; // equal to previous
        assert!(validate_curve(&v).unwrap_err().contains("strictly increase"));
        let mut v = good();
        v[4].pct = 30; // lower than previous 35
        assert!(validate_curve(&v).unwrap_err().contains("must not decrease"));
    }

    #[test]
    fn rejects_out_of_bounds() {
        let mut v = good();
        v[0].temp = 10;
        assert!(validate_curve(&v).is_err());
        let mut v = good();
        v[7].temp = 105;
        assert!(validate_curve(&v).is_err());
        let mut v = good();
        v[7].pct = 101;
        assert!(validate_curve(&v).is_err());
    }

    #[test]
    fn enforces_safety_floors() {
        // Fan nearly off when hot.
        let v = pts(&[(30, 0), (40, 0), (50, 0), (60, 0), (70, 0), (80, 10), (90, 20), (95, 30)]);
        assert!(validate_curve(&v).unwrap_err().contains("safety floor"));
        // Hottest point below 50%.
        let v = pts(&[(20, 0), (25, 5), (30, 10), (35, 15), (40, 20), (45, 25), (50, 30), (55, 45)]);
        assert!(validate_curve(&v).unwrap_err().contains("at least 50"));
    }

    #[test]
    fn encode_decode_roundtrip() {
        let b = encode_curve(&good());
        assert_eq!(&b[..8], &[30, 40, 50, 60, 70, 80, 90, 100]);
        assert_eq!(&b[8..], &[0, 10, 20, 35, 45, 60, 80, 100]);
        assert_eq!(decode_curve(&b).unwrap(), good());
        assert!(decode_curve(&[0u8; 16]).is_none());
        assert!(decode_curve(&[1u8; 8]).is_none());
    }

    #[test]
    fn mode_mappings() {
        assert_eq!(PerfMode::Balanced.asus_id(), 0);
        assert_eq!(PerfMode::Turbo.asus_id(), 1);
        assert_eq!(PerfMode::Silent.asus_id(), 2);
        assert_eq!(PerfMode::Turbo.curve_arg(), 2);
        assert_eq!(PerfMode::Silent.curve_arg(), 1);
        for m in PerfMode::ALL {
            assert_eq!(PerfMode::from_asus_id(m.asus_id()), Some(m));
            assert_eq!(PerfMode::parse(m.as_str()), Some(m));
        }
        assert_eq!(PerfMode::parse("performance"), None);
    }

    #[test]
    fn charge_limit_bounds() {
        assert_eq!(validate_charge_limit(80), Ok(80));
        assert!(validate_charge_limit(19).is_err());
        assert!(validate_charge_limit(101).is_err());
    }
}
