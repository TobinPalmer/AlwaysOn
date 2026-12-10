//! Performance extras: ASUS power limits (PPT) + CPU boost + stability guard (`/perf/limits`,
//! `/perf/cpu-boost`, `/perf/guard`), who holds the dGPU (`/perf/dgpu-apps`), the GPU MUX switch
//! queued for the next restart and deferred Eco (state used by `perf::set_gpu_mode`), observed
//! fan duty→RPM tables (`rpm` in `/perf/curves`), the live `perf.sensors` topic and typical
//! activities with their temperatures (`/perf/sessions`).
//!
//! The ASUS power-limit devices are write-only: the BIOS never reports its own values, so the
//! `default` shown per mode is a nominal figure and "Stock" means "stop overriding and let the
//! BIOS reload its own limits" (by re-selecting the mode), never a write of the nominal values.
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use ao_core::actions::spec;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Query, State};
use axum::routing::{get, post};
use axum::Json;
use once_cell::sync::{Lazy, OnceCell};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::perf::{CurvePoint, Fan, GpuMode, PerfMode};
use crate::platform;
use crate::processes::ProcInfo;
use crate::util::{args, blocking, load_json, save_json};

// ───────────────────────────── persisted state ─────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Revert {
    pub ts: i64,
    pub reason: String,
}

/// A GPU MUX change written to the BIOS that takes effect at the next restart.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct MuxPending {
    pub target: GpuMode,
    pub from: GpuMode,
    /// Boot time when it was queued (a different boot time = it has happened).
    pub boot_ms: i64,
    pub ts: i64,
}

type RpmBuckets = BTreeMap<String, BTreeMap<u8, (f64, u32)>>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct Store {
    /// mode → limit id → watts (overridden values only).
    limits: BTreeMap<String, BTreeMap<String, u32>>,
    /// When non-stock limits were last written (the guard looks for crashes after this).
    limits_applied_ms: Option<i64>,
    /// mode → `disabled|efficient|aggressive`.
    boost: BTreeMap<String, String>,
    /// The plan's PERFBOOSTMODE index before AlwaysOn first changed it.
    boost_original: Option<u32>,
    guard_enabled: bool,
    last_revert: Option<Revert>,
    mux_pending: Option<MuxPending>,
    /// fan → duty % bucket → (average RPM, samples).
    rpm: RpmBuckets,
}

impl Default for Store {
    fn default() -> Self {
        Self {
            limits: BTreeMap::new(),
            limits_applied_ms: None,
            boost: BTreeMap::new(),
            boost_original: None,
            guard_enabled: true,
            last_revert: None,
            mux_pending: None,
            rpm: BTreeMap::new(),
        }
    }
}

static STORE: Lazy<Mutex<Store>> = Lazy::new(|| Mutex::new(Store::default()));
static STORE_PATH: OnceCell<PathBuf> = OnceCell::new();

fn save_store() {
    if let Some(p) = STORE_PATH.get() {
        let s = STORE.lock().clone();
        save_json(p, &s);
    }
}

fn with_store<R>(f: impl FnOnce(&mut Store) -> R) -> R {
    let r = f(&mut STORE.lock());
    save_store();
    r
}

// ───────────────────────────── power limits ─────────────────────────────

pub(crate) struct LimitDef {
    pub id: &'static str,
    pub dev: u32,
    pub min: u32,
    pub max: u32,
    pub label: &'static str,
    pub short: &'static str,
    pub hint: &'static str,
    /// Nominal per-mode values (silent, balanced, turbo); the BIOS doesn't report its own.
    pub nominal: [u32; 3],
}

/// ASUS ACPI power-limit devices (same ids as G-Helper / Linux asus-wmi).
pub(crate) const LIMITS: [LimitDef; 4] = [
    LimitDef {
        id: "spl",
        dev: 0x0012_00A3,
        min: 15,
        max: 80,
        label: "Sustained",
        short: "SPL",
        hint: "What the CPU can draw indefinitely",
        nominal: [30, 45, 65],
    },
    LimitDef {
        id: "sppt",
        dev: 0x0012_00A0,
        min: 15,
        max: 90,
        label: "Slow Boost",
        short: "sPPT",
        hint: "Allowed for a few minutes",
        nominal: [35, 54, 75],
    },
    LimitDef {
        id: "fppt",
        dev: 0x0012_00C1,
        min: 15,
        max: 100,
        label: "Fast Boost",
        short: "fPPT",
        hint: "Short bursts, a few seconds",
        nominal: [45, 65, 80],
    },
    LimitDef {
        id: "gpu_boost",
        dev: 0x0012_00C0,
        min: 5,
        max: 25,
        label: "GPU Dynamic Boost",
        short: "GPU",
        hint: "Extra watts shifted from the CPU to the GPU",
        nominal: [5, 15, 25],
    },
];

const BOOST_MODES: [&str; 3] = ["disabled", "efficient", "aggressive"];

/// Limit ids whose ACPI device is present (probed once).
static PRESENT: Lazy<RwLock<Vec<&'static str>>> = Lazy::new(|| RwLock::new(Vec::new()));
static BOOST_OK: AtomicBool = AtomicBool::new(false);

fn mode_idx(m: PerfMode) -> usize {
    match m {
        PerfMode::Silent => 0,
        PerfMode::Balanced => 1,
        PerfMode::Turbo => 2,
    }
}

fn def(id: &str) -> Option<&'static LimitDef> {
    LIMITS.iter().find(|d| d.id == id)
}

/// PERFBOOSTMODE index → UI name.
pub fn boost_name(idx: u32) -> &'static str {
    match idx {
        0 => "disabled",
        3 | 4 | 6 => "efficient",
        _ => "aggressive",
    }
}

pub fn boost_index(name: &str) -> Option<u32> {
    match name {
        "disabled" => Some(0),
        "efficient" => Some(3),
        "aggressive" => Some(2),
        _ => None,
    }
}

/// Effective value of a limit for `mode`: the override or the nominal default.
fn effective(mode: PerfMode, over: &BTreeMap<String, u32>, id: &str) -> Option<u32> {
    let d = def(id)?;
    Some(over.get(id).copied().unwrap_or(d.nominal[mode_idx(mode)]))
}

/// Ranges + SPL ≤ sPPT ≤ fPPT (among the adjustable limits).
pub(crate) fn validate_limits(mode: PerfMode, over: &BTreeMap<String, u32>, present: &[&str]) -> Result<(), String> {
    for (id, v) in over {
        let d = def(id).ok_or_else(|| format!("unknown limit '{id}'"))?;
        if !present.contains(&d.id) {
            return Err(format!("{} isn't adjustable on this PC", d.short));
        }
        if *v < d.min || *v > d.max {
            return Err(format!("{} must be {}–{} W", d.short, d.min, d.max));
        }
    }
    let chain: Vec<u32> = ["spl", "sppt", "fppt"].iter().filter(|id| present.contains(id)).filter_map(|id| effective(mode, over, id)).collect();
    if chain.windows(2).any(|w| w[0] > w[1]) {
        return Err("Limits must rise: SPL ≤ sPPT ≤ fPPT".into());
    }
    Ok(())
}

/// Preset values for the adjustable limits (`stock` = no overrides).
pub(crate) fn preset_values(id: &str, mode: PerfMode, present: &[&str]) -> Option<BTreeMap<String, u32>> {
    let mut out = BTreeMap::new();
    for d in LIMITS.iter().filter(|d| present.contains(&d.id)) {
        let n = d.nominal[mode_idx(mode)];
        let v = match id {
            "stock" => continue,
            "quiet" if d.id == "gpu_boost" => d.min,
            "quiet" => ((n as f64 * 0.75).round() as u32).clamp(d.min, d.max),
            "max" => d.max,
            _ => return None,
        };
        out.insert(d.id.to_string(), v);
    }
    Some(out)
}

fn presets_json(mode: PerfMode, present: &[&str]) -> Value {
    let mut stock = serde_json::Map::new();
    for d in LIMITS.iter().filter(|d| present.contains(&d.id)) {
        stock.insert(d.id.into(), json!(d.nominal[mode_idx(mode)]));
    }
    json!([
        { "id": "quiet", "label": "Quiet", "hint": "Cooler and quieter, a little slower", "limits": preset_values("quiet", mode, present), "tuning": {} },
        { "id": "stock", "label": "Stock", "hint": "ASUS defaults for this mode", "limits": stock, "tuning": {} },
        { "id": "max", "label": "Max", "hint": "Every watt; louder and hotter", "limits": preset_values("max", mode, present), "tuning": {} },
    ])
}

fn guard_json() -> Value {
    let s = STORE.lock();
    json!({ "enabled": s.guard_enabled, "last_revert": s.last_revert })
}

fn resolve_mode(ctx: &Ctx, mode: Option<&str>) -> Result<PerfMode, ApiError> {
    match mode.filter(|m| !m.trim().is_empty()) {
        Some(m) => PerfMode::parse(m).ok_or_else(|| ApiError::bad(format!("unknown mode '{m}' (silent|balanced|turbo)"))),
        None => crate::perf::current_mode_now(ctx).ok_or_else(|| ApiError::bad("current mode unknown; pass \"mode\" explicitly")),
    }
}

async fn limits_json(ctx: &Ctx, mode: PerfMode) -> Result<Value, ApiError> {
    let present = PRESENT.read().clone();
    let boost_ok = BOOST_OK.load(Ordering::Relaxed);
    if present.is_empty() && !boost_ok {
        return Err(ApiError::unsupported("power limits and CPU boost"));
    }
    let cur_idx = if boost_ok { platform::cpu_boost().await } else { None };
    let st = STORE.lock().clone();
    let default_idx = st.boost_original.or(cur_idx);
    let active = crate::perf::current_mode_now(ctx) == Some(mode);
    let boost = st
        .boost
        .get(mode.as_str())
        .cloned()
        .or_else(|| if active { cur_idx } else { default_idx }.map(|i| boost_name(i).to_string()));
    let over = st.limits.get(mode.as_str()).cloned().unwrap_or_default();
    let limits: Vec<Value> = LIMITS
        .iter()
        .filter(|d| present.contains(&d.id))
        .map(|d| {
            let n = d.nominal[mode_idx(mode)];
            let v = over.get(d.id).copied();
            json!({
                "id": d.id, "label": d.label, "short": d.short, "hint": d.hint, "min": d.min, "max": d.max,
                "step": 1, "unit": "W", "value": v.unwrap_or(n), "default": n, "overridden": v.is_some(),
            })
        })
        .collect();
    Ok(json!({
        "mode": mode,
        "active": active,
        "cpu_boost": boost,
        "cpu_boost_default": default_idx.map(boost_name),
        "cpu_boost_modes": if boost_ok { BOOST_MODES.to_vec() } else { vec![] },
        "cpu_boost_supported": boost_ok,
        "limits": limits,
        "limits_supported": !present.is_empty(),
        "defaults": "nominal",
        "tuning": [],
        "presets": if present.is_empty() { json!([]) } else { presets_json(mode, &present) },
        "guard": guard_json(),
    }))
}

async fn write_limits(over: &BTreeMap<String, u32>) -> Result<(), ApiError> {
    let present = PRESENT.read().clone();
    // Same order as G-Helper: sustained first, then the boost windows.
    for d in LIMITS.iter().filter(|d| present.contains(&d.id)) {
        if let Some(w) = over.get(d.id).copied() {
            let dev = d.dev;
            blocking(move || platform::hw_set_ppt(dev, w)).await?;
        }
    }
    Ok(())
}

/// Called by `perf::apply_mode` (with the perf write lock held) after the BIOS mode switch,
/// which resets the power limits: re-apply this mode's overrides and CPU boost.
pub(crate) async fn apply_for_mode(mode: PerfMode) {
    let (mut over, boost, original) = {
        let s = STORE.lock();
        (s.limits.get(mode.as_str()).cloned().unwrap_or_default(), s.boost.get(mode.as_str()).cloned(), s.boost_original)
    };
    // An active performance profile's preset replaces the mode's own overrides while it applies.
    if let Some(id) = PROFILE_LIMITS.read().clone() {
        let present = PRESENT.read().clone();
        over = preset_values(&id, mode, &present).unwrap_or_default();
    }
    if !over.is_empty() {
        if let Err(e) = write_limits(&over).await {
            tracing::warn!("re-applying power limits for {}: {e}", mode.as_str());
        }
    }
    if BOOST_OK.load(Ordering::Relaxed) {
        // A mode without its own boost setting gets the plan's original value back.
        let target = boost.as_deref().and_then(boost_index).or(original);
        if let Some(t) = target {
            if platform::cpu_boost().await != Some(t) {
                if let Err(e) = platform::set_cpu_boost(t).await {
                    tracing::warn!("CPU boost for {}: {e}", mode.as_str());
                }
            }
        }
    }
}

/// Limits preset (`quiet|stock|max`) forced by the active performance profile; not persisted.
static PROFILE_LIMITS: RwLock<Option<String>> = RwLock::new(None);

/// Set/clear the profile's limits preset. The caller re-applies the mode afterwards (which
/// reloads the BIOS stock limits and then writes the preset through `apply_for_mode`).
pub(crate) fn set_profile_limits(preset: Option<&str>) {
    let p = preset.filter(|p| matches!(*p, "quiet" | "stock" | "max")).map(str::to_string);
    if p.as_deref().is_some_and(|p| p != "stock") && !PRESENT.read().is_empty() {
        with_store(|s| s.limits_applied_ms = s.limits_applied_ms.or(Some(now_ms())));
    }
    *PROFILE_LIMITS.write() = p;
}

#[derive(Deserialize, Default)]
struct LimitsBody {
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    preset: Option<String>,
    #[serde(default)]
    spl: Option<f64>,
    #[serde(default)]
    sppt: Option<f64>,
    #[serde(default)]
    fppt: Option<f64>,
    #[serde(default)]
    gpu_boost: Option<f64>,
    #[serde(default)]
    cpu_uv: Option<f64>,
    #[serde(default)]
    gpu_core: Option<f64>,
    #[serde(default)]
    gpu_mem: Option<f64>,
}

async fn set_limits(ctx: &Ctx, b: LimitsBody) -> Result<Value, ApiError> {
    let present = PRESENT.read().clone();
    if present.is_empty() {
        return Err(ApiError::unsupported("power limits"));
    }
    for (what, v) in [("CPU undervolt", b.cpu_uv), ("GPU core clock offset", b.gpu_core), ("GPU memory clock offset", b.gpu_mem)] {
        if v.is_some_and(|v| v != 0.0) {
            return Err(ApiError::unsupported(format!("{what} (no supported tuning interface on this PC)")));
        }
    }
    let mode = resolve_mode(ctx, b.mode.as_deref())?;
    let before = STORE.lock().limits.get(mode.as_str()).cloned().unwrap_or_default();
    let mut over = match b.preset.as_deref() {
        Some(p) => preset_values(p, mode, &present).ok_or_else(|| ApiError::bad(format!("unknown preset '{p}' (quiet|stock|max)")))?,
        None => before.clone(),
    };
    for (id, v) in [("spl", b.spl), ("sppt", b.sppt), ("fppt", b.fppt), ("gpu_boost", b.gpu_boost)] {
        let Some(v) = v else { continue };
        if !v.is_finite() || v < 0.0 {
            return Err(ApiError::bad(format!("{id} must be a number of watts")));
        }
        over.insert(id.to_string(), v.round() as u32);
    }
    validate_limits(mode, &over, &present).map_err(ApiError::bad)?;
    let dropped = before.keys().any(|k| !over.contains_key(k));
    with_store(|s| {
        if over.is_empty() {
            s.limits.remove(mode.as_str());
        } else {
            s.limits.insert(mode.as_str().to_string(), over.clone());
            s.limits_applied_ms = Some(now_ms());
        }
        if s.limits.is_empty() {
            s.limits_applied_ms = None;
        }
    });
    if crate::perf::current_mode_now(ctx) == Some(mode) {
        let _g = crate::perf::lock_writes().await;
        if dropped {
            // Re-selecting the mode makes the BIOS reload its stock limits; apply_mode then
            // re-writes whatever overrides remain.
            crate::perf::apply_mode_locked(ctx, mode).await?;
        } else {
            write_limits(&over).await?;
        }
    }
    let summary = if over.is_empty() {
        "stock".to_string()
    } else {
        LIMITS.iter().filter_map(|d| over.get(d.id).map(|v| format!("{} {v} W", d.short))).collect::<Vec<_>>().join(" · ")
    };
    ctx.timeline().warn("perf", format!("Power limits for {}: {summary}", mode.as_str()));
    limits_json(ctx, mode).await
}

#[derive(Deserialize)]
struct BoostBody {
    mode: String,
    #[serde(default)]
    mode_for: Option<String>,
}

async fn set_boost(ctx: &Ctx, b: BoostBody) -> Result<Value, ApiError> {
    if !BOOST_OK.load(Ordering::Relaxed) {
        return Err(ApiError::unsupported("CPU boost mode"));
    }
    let idx = boost_index(b.mode.trim()).ok_or_else(|| ApiError::bad("mode must be disabled|efficient|aggressive"))?;
    let pm = resolve_mode(ctx, b.mode_for.as_deref())?;
    if STORE.lock().boost_original.is_none() {
        let orig = platform::cpu_boost().await;
        with_store(|s| s.boost_original = s.boost_original.or(orig));
    }
    with_store(|s| {
        s.boost.insert(pm.as_str().to_string(), b.mode.trim().to_string());
    });
    if crate::perf::current_mode_now(ctx) == Some(pm) {
        platform::set_cpu_boost(idx).await?;
    }
    ctx.timeline().info("perf", format!("CPU boost for {}: {}", pm.as_str(), b.mode.trim()));
    limits_json(ctx, pm).await
}

/// Stability guard: after an unexpected shutdown or a WHEA hardware error since non-stock limits
/// were applied, go back to stock.
async fn guard_check(ctx: &Ctx) {
    let (enabled, since) = {
        let s = STORE.lock();
        let profile = PROFILE_LIMITS.read().as_deref().is_some_and(|p| p != "stock");
        (s.guard_enabled, s.limits_applied_ms.filter(|_| !s.limits.is_empty() || profile))
    };
    let (true, Some(since)) = (enabled, since) else { return };
    let Some((_ts, reason)) = platform::crash_event_since(since).await else { return };
    with_store(|s| {
        s.limits.clear();
        s.limits_applied_ms = None;
        s.last_revert = Some(Revert { ts: now_ms(), reason: reason.clone() });
    });
    *PROFILE_LIMITS.write() = None;
    if let Some(m) = crate::perf::current_mode_now(ctx) {
        let _g = crate::perf::lock_writes().await;
        if let Err(e) = crate::perf::apply_mode_locked(ctx, m).await {
            tracing::warn!("stability guard: re-applying {}: {e}", m.as_str());
        }
    }
    ctx.timeline().push("perf", ao_core::timeline::Level::Warning, "Stability Guard restored stock power limits".to_string(), Some(reason));
}

// ───────────────────────────── dGPU apps / MUX / deferred Eco ─────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DgpuApp {
    pub name: String,
    pub pid: u32,
    pub label: String,
    pub kind: &'static str,
    pub hint: &'static str,
    pub icon_url: Option<String>,
}

const MINERS: [&str; 13] = [
    "bzminer", "xmrig", "t-rex", "lolminer", "miner", "nbminer", "teamredminer", "rigel", "onezerominer", "srbminer-multi", "nanominer",
    "excavator", "gminer",
];
const GAME_DIRS: [&str; 8] = [
    "\\steamapps\\common\\",
    "/steamapps/common/",
    "\\epic games\\",
    "\\gog galaxy\\games\\",
    "\\xboxgames\\",
    "\\riot games\\",
    "\\ubisoft game launcher\\games\\",
    "\\ea games\\",
];

pub(crate) fn stem(name: &str) -> String {
    name.strip_suffix(".exe").or_else(|| name.strip_suffix(".EXE")).unwrap_or(name).to_string()
}

pub(crate) fn is_miner(name: &str) -> bool {
    let s = stem(name).to_ascii_lowercase();
    MINERS.contains(&s.as_str())
}

pub(crate) fn is_game(exe: Option<&str>) -> bool {
    exe.map(|e| e.to_ascii_lowercase()).is_some_and(|e| GAME_DIRS.iter().any(|d| e.contains(d)))
}

pub(crate) fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub(crate) fn icon_url(exe: Option<&str>) -> Option<String> {
    exe.filter(|e| cfg!(windows) && !e.is_empty()).map(|e| format!("/api/v1/processes/icon?exe={}", url_encode(e)))
}

fn label_for(p: &ProcInfo) -> String {
    p.description.clone().filter(|d| !d.trim().is_empty()).unwrap_or_else(|| stem(&p.name))
}

/// Blocking: processes holding the discrete GPU, one per exe name.
pub(crate) fn dgpu_apps() -> Vec<DgpuApp> {
    let pids = crate::gpu::gpu_pids();
    if pids.is_empty() {
        return vec![];
    }
    let procs = crate::processes::snapshot().unwrap_or_default();
    let mut out: Vec<DgpuApp> = Vec::new();
    for pid in pids {
        let p = procs.iter().find(|p| p.pid == pid);
        let name = p.map(|p| p.name.clone()).unwrap_or_else(|| format!("pid {pid}"));
        if out.iter().any(|a| a.name.eq_ignore_ascii_case(&name)) {
            continue;
        }
        let exe = p.and_then(|p| p.exe.clone());
        let (kind, hint) = if is_miner(&name) {
            ("miner", "Mining pauses until you start it again")
        } else if is_game(exe.as_deref()) {
            ("game", "Save your progress first: the game will close")
        } else {
            ("app", "It closes; reopen it afterwards")
        };
        out.push(DgpuApp {
            label: p.map(label_for).unwrap_or_else(|| name.clone()),
            name,
            pid,
            kind,
            hint,
            icon_url: icon_url(exe.as_deref()),
        });
    }
    out
}

pub(crate) fn boot_ms() -> i64 {
    crate::powerinfo::boot_ms()
}

fn same_boot(a: i64, b: i64) -> bool {
    (a - b).abs() < 120_000
}

/// The MUX change queued for the next restart (if this is still the same boot).
pub(crate) fn mux_pending() -> Option<MuxPending> {
    STORE.lock().mux_pending.filter(|p| same_boot(p.boot_ms, boot_ms()))
}

pub(crate) fn set_mux_pending(p: Option<MuxPending>) {
    with_store(|s| s.mux_pending = p);
}

/// The BIOS may report the newly written MUX value before the restart; until then the mode the
/// PC is actually in is the one we switched from.
pub(crate) fn effective_gpu_mode(raw: Option<GpuMode>) -> Option<GpuMode> {
    match mux_pending() {
        Some(p) => Some(p.from),
        None => raw,
    }
}

/// After a restart: finish a queued switch (Ultimate → Eco boots in Standard, so turn Eco on now).
async fn finish_mux(ctx: &Ctx) {
    let Some(p) = STORE.lock().mux_pending else { return };
    if same_boot(p.boot_ms, boot_ms()) {
        return;
    }
    set_mux_pending(None);
    let now = blocking(|| Ok(platform::hw_gpu_mode())).await.ok().flatten();
    if p.target == GpuMode::Eco && now == Some(GpuMode::Standard) {
        if let Err(e) = blocking(|| platform::hw_set_gpu_eco(true)).await {
            tracing::warn!("finishing GPU switch to Eco: {e}");
        }
    }
    let now = blocking(|| Ok(platform::hw_gpu_mode())).await.ok().flatten();
    let name = |m: Option<GpuMode>| match m {
        Some(GpuMode::Eco) => "Eco",
        Some(GpuMode::Standard) => "Standard",
        Some(GpuMode::Ultimate) => "Ultimate",
        None => "unknown",
    };
    if now == Some(p.target) {
        ctx.timeline().info("perf", format!("GPU mode is now {} (after restart)", name(now)));
    } else {
        ctx.timeline().warn("perf", format!("GPU switch to {} didn't take effect; it's {}", name(Some(p.target)), name(now)));
    }
}

static DEFERRED: Mutex<Option<GpuMode>> = Mutex::new(None);
static DEFERRED_RUNNING: AtomicBool = AtomicBool::new(false);

pub(crate) fn deferred() -> Option<GpuMode> {
    *DEFERRED.lock()
}

pub(crate) fn cancel_deferred() -> bool {
    DEFERRED.lock().take().is_some()
}

/// Switch to `mode` as soon as nothing holds the dGPU (checked every 5 s).
pub(crate) fn start_deferred(ctx: &Ctx, mode: GpuMode) {
    *DEFERRED.lock() = Some(mode);
    if DEFERRED_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut last: Vec<String> = Vec::new();
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let Some(m) = deferred() else { break };
            let raw = blocking(|| Ok(platform::hw_gpu_mode())).await.ok().flatten();
            if raw == Some(m) {
                cancel_deferred();
                crate::perf::publish(&ctx).await;
                break;
            }
            let apps = blocking(|| Ok(dgpu_apps())).await.unwrap_or_default();
            if apps.is_empty() {
                cancel_deferred();
                let req = crate::perf::GpuReq { mode: Some(m), ..Default::default() };
                if let Err(e) = crate::perf::set_gpu_mode(&ctx, req).await {
                    tracing::warn!("deferred GPU switch: {}", e.message());
                    ctx.timeline().warn("perf", "Couldn't switch the GPU after the apps closed".to_string());
                    crate::perf::publish(&ctx).await;
                }
                break;
            }
            let labels: Vec<String> = apps.into_iter().map(|a| a.label).collect();
            if labels != last {
                last = labels;
                crate::perf::publish(&ctx).await;
            }
        }
        DEFERRED_RUNNING.store(false, Ordering::SeqCst);
    });
}

/// Labels of the apps a deferred switch is waiting for (blocking).
pub(crate) fn deferred_waiting() -> Vec<String> {
    if deferred().is_none() {
        return vec![];
    }
    dgpu_apps().into_iter().map(|a| a.label).collect()
}

/// Structured error for `POST /perf/gpu-mode` (409 bodies carry `apps` / `restart_required`).
pub enum GpuErr {
    Api(ApiError),
    Conflict(Value),
}

impl From<ApiError> for GpuErr {
    fn from(e: ApiError) -> Self {
        GpuErr::Api(e)
    }
}

impl GpuErr {
    pub fn message(&self) -> String {
        match self {
            GpuErr::Api(e) => e.to_string(),
            GpuErr::Conflict(v) => v["error"].as_str().unwrap_or("conflict").to_string(),
        }
    }
    pub fn into_api(self) -> ApiError {
        match self {
            GpuErr::Api(e) => e,
            GpuErr::Conflict(v) => ApiError::Conflict(v["error"].as_str().unwrap_or("conflict").to_string()),
        }
    }
}

// ───────────────────────────── duty → RPM tables ─────────────────────────────

pub(crate) fn interp(points: &[CurvePoint], t: f64) -> Option<f64> {
    let first = points.first()?;
    if t <= first.temp as f64 {
        return Some(first.pct as f64);
    }
    for w in points.windows(2) {
        let (a, b) = (w[0], w[1]);
        if t <= b.temp as f64 {
            let span = (b.temp as f64 - a.temp as f64).max(1.0);
            return Some(a.pct as f64 + (b.pct as f64 - a.pct as f64) * (t - a.temp as f64) / span);
        }
    }
    points.last().map(|p| p.pct as f64)
}

/// `[[pct, rpm]]` (≥ 3 observed buckets), sorted by pct.
pub(crate) fn rpm_table(buckets: Option<&BTreeMap<u8, (f64, u32)>>) -> Option<Vec<[u32; 2]>> {
    let b = buckets?;
    let rows: Vec<[u32; 2]> = b.iter().filter(|(_, (_, n))| *n >= 3).map(|(p, (r, _))| [*p as u32, (r / 10.0).round() as u32 * 10]).collect();
    (rows.len() >= 3).then_some(rows)
}

/// `rpm` for GET /perf/curves: `{cpu?: [[pct, rpm]], gpu?: …}` or null until enough is observed.
pub(crate) fn rpm_json() -> Value {
    let s = STORE.lock();
    let mut m = serde_json::Map::new();
    for fan in ["cpu", "gpu"] {
        if let Some(t) = rpm_table(s.rpm.get(fan)) {
            m.insert(fan.into(), json!(t));
        }
    }
    if m.is_empty() {
        Value::Null
    } else {
        Value::Object(m)
    }
}

static LAST_TEMP: Lazy<Mutex<HashMap<&'static str, f64>>> = Lazy::new(|| Mutex::new(HashMap::new()));

/// Pair the duty the active curve asks for at the current temperature with the measured RPM,
/// only while the temperature is steady (so the fan has caught up).
async fn rpm_tick(ctx: &Ctx) {
    if !crate::perf::hw_caps().fan_curves {
        return;
    }
    let Some(mode) = crate::perf::current_mode_now(ctx) else { return };
    let Some(s) = crate::telemetry::latest() else { return };
    let c = ctx.clone();
    let Ok(curves) = blocking(move || Ok(crate::perf::active_curves(&c, mode))).await else { return };
    let mut changed = false;
    for (fan, key, sensor, temp) in [
        (Fan::Cpu, "cpu", "CPU", s.cpu.temp_c),
        (Fan::Gpu, "gpu", "GPU", s.gpu.first().and_then(|g| g.temp_c)),
    ] {
        let (Some(t), Some(rpm)) = (temp, s.fans.iter().find(|f| f.name == sensor).map(|f| f.rpm)) else { continue };
        let prev = LAST_TEMP.lock().insert(key, t);
        if prev.is_none_or(|p| (p - t).abs() > 1.5) {
            continue;
        }
        let pts = match fan {
            Fan::Cpu => &curves.0,
            Fan::Gpu => &curves.1,
        };
        let Some(pct) = pts.as_deref().and_then(|p| interp(p, t)) else { continue };
        let bucket = ((pct / 5.0).round() * 5.0).clamp(0.0, 100.0) as u8;
        let mut st = STORE.lock();
        let e = st.rpm.entry(key.to_string()).or_default().entry(bucket).or_insert((0.0, 0));
        let n = e.1.min(199) as f64;
        e.0 = (e.0 * n + rpm as f64) / (n + 1.0);
        e.1 = e.1.saturating_add(1);
        changed = true;
    }
    let _ = changed;
}

// ───────────────────────────── perf.sensors ─────────────────────────────

async fn sensors_tick(ctx: &Ctx) {
    if ctx.hub().receiver_count() == 0 {
        return;
    }
    let (mhz, watts) = blocking(|| Ok(platform::cpu_sensors())).await.unwrap_or((None, None));
    let g = crate::telemetry::latest().and_then(|s| s.gpu.into_iter().next());
    ctx.hub().publish(
        "perf.sensors",
        json!({
            "ts": now_ms(),
            "cpu_w": watts.map(|w| crate::util::round(w, 1)),
            "cpu_mhz": mhz,
            "gpu_w": g.as_ref().and_then(|g| g.power_w),
            "gpu_mhz": g.as_ref().and_then(|g| g.clock_mhz),
            "gpu_hotspot_c": Value::Null,
        }),
    );
}

// ───────────────────────────── activity sessions ─────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct SessKey {
    id: String,
    label: String,
    app: Option<String>,
    exe: Option<String>,
    kind: String,
}

/// (ts, key index, cpu °C, gpu °C) per minute.
type SessSample = (i64, u16, Option<f32>, Option<f32>);

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Sessions {
    keys: Vec<SessKey>,
    samples: Vec<SessSample>,
}

static SESSIONS: Lazy<Mutex<Sessions>> = Lazy::new(|| Mutex::new(Sessions::default()));
const SESSION_DAYS: i64 = 7;

const IGNORE: [&str; 24] = [
    "system", "idle", "registry", "memory compression", "secure system", "dwm", "csrss", "svchost", "msmpeng", "searchindexer",
    "wmiprvse", "audiodg", "explorer", "runtimebroker", "lsass", "services", "conhost", "powershell", "nvidia-smi", "alwayson",
    "searchhost", "nvcontainer", "asusoptimization", "armourycrate.service",
];
const WORK: [&str; 12] = [
    "code", "devenv", "idea64", "pycharm64", "rider64", "clion64", "webstorm64", "cursor", "windowsterminal", "excel", "winword", "powerpnt",
];
const BROWSERS: [&str; 7] = ["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc"];

/// Pure: what the PC is mostly doing right now → session key.
fn classify(procs: &[ProcInfo]) -> SessKey {
    if procs.iter().any(|p| is_miner(&p.name) && (p.cpu > 1.0 || p.gpu.unwrap_or(0.0) > 5.0)) {
        return SessKey { id: "mining".into(), label: "Mining".into(), app: None, exe: None, kind: "mining".into() };
    }
    let score = |p: &ProcInfo| p.cpu + p.gpu.unwrap_or(0.0) * 0.5;
    let top = procs
        .iter()
        .filter(|p| !IGNORE.contains(&stem(&p.name).to_ascii_lowercase().as_str()))
        .filter(|p| p.cpu >= 3.0 || p.gpu.unwrap_or(0.0) >= 10.0)
        .max_by(|a, b| score(a).total_cmp(&score(b)));
    let Some(p) = top else {
        return SessKey { id: "idle".into(), label: "Idle".into(), app: None, exe: None, kind: "idle".into() };
    };
    let s = stem(&p.name).to_ascii_lowercase();
    let kind = if is_game(p.exe.as_deref()) {
        "game"
    } else if BROWSERS.contains(&s.as_str()) {
        "browse"
    } else if WORK.contains(&s.as_str()) {
        "work"
    } else {
        "app"
    };
    SessKey { id: s, label: label_for(p), app: Some(p.name.clone()), exe: p.exe.clone(), kind: kind.into() }
}

fn session_path(ctx: &Ctx) -> PathBuf {
    ctx.paths().sub("system").join("perf-sessions.json")
}

fn record_session(key: SessKey, cpu_t: Option<f64>, gpu_t: Option<f64>, now: i64) {
    let mut s = SESSIONS.lock();
    let idx = match s.keys.iter().position(|k| k.id == key.id) {
        Some(i) => {
            s.keys[i] = key;
            i
        }
        None => {
            s.keys.push(key);
            s.keys.len() - 1
        }
    };
    s.samples.push((now, idx as u16, cpu_t.map(|t| t as f32), gpu_t.map(|t| t as f32)));
    let cutoff = now - SESSION_DAYS * 86_400_000;
    s.samples.retain(|x| x.0 >= cutoff);
    // Drop keys nobody references any more (re-indexing the samples).
    if s.keys.len() > 200 {
        let used: std::collections::BTreeSet<u16> = s.samples.iter().map(|x| x.1).collect();
        let map: HashMap<u16, u16> = used.iter().enumerate().map(|(new, old)| (*old, new as u16)).collect();
        let keys: Vec<SessKey> = used.iter().map(|i| s.keys[*i as usize].clone()).collect();
        s.keys = keys;
        for x in s.samples.iter_mut() {
            x.1 = map[&x.1];
        }
    }
}

/// Pure aggregation: hours and average temperatures per activity, busiest first.
fn sessions_json_from(s: &Sessions) -> Value {
    #[derive(Default)]
    struct Acc {
        n: u32,
        ct: f64,
        cn: u32,
        gt: f64,
        gn: u32,
    }
    let mut acc: BTreeMap<u16, Acc> = BTreeMap::new();
    for (_, k, c, g) in &s.samples {
        let a = acc.entry(*k).or_default();
        a.n += 1;
        if let Some(c) = c {
            a.ct += *c as f64;
            a.cn += 1;
        }
        if let Some(g) = g {
            a.gt += *g as f64;
            a.gn += 1;
        }
    }
    let mut rows: Vec<(u32, Value)> = acc
        .into_iter()
        .filter(|(_, a)| a.n >= 15)
        .filter_map(|(k, a)| {
            let key = s.keys.get(k as usize)?;
            Some((
                a.n,
                json!({
                    "id": key.id,
                    "label": key.label,
                    "app": key.app,
                    "icon_url": icon_url(key.exe.as_deref()),
                    "kind": key.kind,
                    "hours": crate::util::round(a.n as f64 / 60.0, 1),
                    "cpu_temp": (a.cn > 0).then(|| (a.ct / a.cn as f64).round()),
                    "gpu_temp": (a.gn > 0).then(|| (a.gt / a.gn as f64).round()),
                }),
            ))
        })
        .collect();
    rows.sort_by_key(|r| std::cmp::Reverse(r.0));
    json!({ "sessions": rows.into_iter().take(8).map(|r| r.1).collect::<Vec<_>>(), "window_days": SESSION_DAYS })
}

async fn session_tick(ctx: &Ctx, n: &mut u32) {
    let Ok(procs) = blocking(crate::processes::snapshot).await else { return };
    let key = classify(&procs);
    let s = crate::telemetry::latest();
    let cpu_t = s.as_ref().and_then(|s| s.cpu.temp_c);
    let gpu_t = s.as_ref().and_then(|s| s.gpu.first().and_then(|g| g.temp_c));
    record_session(key, cpu_t, gpu_t, now_ms());
    *n += 1;
    if (*n).is_multiple_of(10) {
        let snap = SESSIONS.lock().clone();
        save_json(&session_path(ctx), &snap);
        save_store(); // persists the learned RPM buckets too
    }
}

// ───────────────────────────── HTTP ─────────────────────────────

#[derive(Deserialize)]
struct ModeQ {
    mode: Option<String>,
}

async fn get_limits(State(ctx): State<Ctx>, Query(q): Query<ModeQ>) -> ApiResult<Json<Value>> {
    let mode = resolve_mode(&ctx, q.mode.as_deref())?;
    Ok(Json(limits_json(&ctx, mode).await?))
}

async fn post_limits(State(ctx): State<Ctx>, Json(b): Json<LimitsBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_limits(&ctx, b).await?))
}

async fn post_boost(State(ctx): State<Ctx>, Json(b): Json<BoostBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_boost(&ctx, b).await?))
}

#[derive(Deserialize)]
struct GuardBody {
    enabled: bool,
}

async fn post_guard(State(ctx): State<Ctx>, Json(b): Json<GuardBody>) -> Json<Value> {
    with_store(|s| s.guard_enabled = b.enabled);
    ctx.timeline().info("perf", format!("Stability Guard {}", if b.enabled { "on" } else { "off" }));
    Json(guard_json())
}

async fn get_dgpu_apps() -> ApiResult<Json<Value>> {
    let eco = blocking(|| Ok(platform::hw_gpu_mode())).await? == Some(GpuMode::Eco);
    let apps = if eco { vec![] } else { blocking(|| Ok(dgpu_apps())).await? };
    Ok(Json(json!({ "apps": apps })))
}

async fn get_sessions() -> Json<Value> {
    let s = SESSIONS.lock().clone();
    Json(sessions_json_from(&s))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/perf/limits", get(get_limits).post(post_limits))
        .route("/perf/cpu-boost", post(post_boost))
        .route("/perf/guard", post(post_guard))
        .route("/perf/dgpu-apps", get(get_dgpu_apps))
        .route("/perf/sessions", get(get_sessions))
}

// ───────────────────────────── start ─────────────────────────────

pub fn start(ctx: &Ctx) {
    let _ = STORE_PATH.set(ctx.paths().sub("system").join("perf-extra.json"));
    if let Some(p) = STORE_PATH.get() {
        if let Some(s) = load_json::<Store>(p) {
            *STORE.lock() = s;
        }
    }
    if let Some(s) = load_json::<Sessions>(&session_path(ctx)) {
        *SESSIONS.lock() = s;
    }
    ctx.set_cap("perf_limits", false);
    ctx.set_cap("cpu_boost", false);
    ctx.set_cap("perf_sensors", true);
    ctx.actions().register(
        spec("perf.set_limits", "Set CPU/GPU power limits (watts) for a performance mode")
            .args(json!({
                "spl": "watts (optional)", "sppt": "watts (optional)", "fppt": "watts (optional)", "gpu_boost": "watts (optional)",
                "preset": "quiet|stock|max (optional)", "mode": "silent|balanced|turbo (optional, defaults to current)"
            }))
            .danger(),
        |ctx, v| async move { set_limits(&ctx, args(v)?).await },
    );
    ctx.actions().register(
        spec("perf.set_cpu_boost", "Set the CPU boost policy for a performance mode")
            .args(json!({ "mode": "disabled|efficient|aggressive", "mode_for": "silent|balanced|turbo (optional)" })),
        |ctx, v| async move { set_boost(&ctx, args(v)?).await },
    );

    let c = ctx.clone();
    tokio::spawn(async move {
        // Wait for perf's hardware probe.
        while !crate::perf::hw_caps().probed {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        let hw = crate::perf::hw_caps();
        let present: Vec<&'static str> = if hw.asus {
            blocking(|| Ok(LIMITS.iter().filter(|d| platform::hw_ppt_supported(d.dev)).map(|d| d.id).collect())).await.unwrap_or_default()
        } else {
            vec![]
        };
        tracing::info!("perf limits: {present:?}");
        c.set_cap("perf_limits", !present.is_empty());
        *PRESENT.write() = present;
        let boost_ok = platform::cpu_boost().await.is_some();
        BOOST_OK.store(boost_ok, Ordering::Relaxed);
        c.set_cap("cpu_boost", boost_ok);
        finish_mux(&c).await;
        guard_check(&c).await;
        // perf::start re-applied the mode before PRESENT was known; apply this mode's extras now.
        if let Some(m) = crate::perf::current_mode_now(&c) {
            let _g = crate::perf::lock_writes().await;
            apply_for_mode(m).await;
        }
        crate::perf::publish(&c).await;
    });

    let c = ctx.clone();
    tokio::spawn(async move {
        let mut tick: u64 = 0;
        let mut sessions = 0u32;
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            tick += 1;
            sensors_tick(&c).await;
            if tick.is_multiple_of(5) {
                rpm_tick(&c).await;
            }
            if tick.is_multiple_of(30) {
                session_tick(&c, &mut sessions).await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, name: &str, cpu: f64, exe: Option<&str>) -> ProcInfo {
        ProcInfo {
            pid,
            parent: None,
            name: name.into(),
            cpu,
            mem: 0,
            user: None,
            exe: exe.map(String::from),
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
    fn limit_validation() {
        let present = ["spl", "sppt", "fppt", "gpu_boost"];
        let mut o = BTreeMap::new();
        o.insert("spl".to_string(), 50);
        assert!(validate_limits(PerfMode::Balanced, &o, &present).is_ok());
        o.insert("spl".to_string(), 60); // > nominal sPPT 54
        assert!(validate_limits(PerfMode::Balanced, &o, &present).unwrap_err().contains("must rise"));
        o.insert("sppt".to_string(), 60);
        assert!(validate_limits(PerfMode::Balanced, &o, &present).is_ok());
        o.insert("fppt".to_string(), 120);
        assert!(validate_limits(PerfMode::Balanced, &o, &present).unwrap_err().contains("15–100"));
        let mut o = BTreeMap::new();
        o.insert("gpu_boost".to_string(), 10);
        assert!(validate_limits(PerfMode::Turbo, &o, &["spl"]).unwrap_err().contains("isn't adjustable"));
    }

    #[test]
    fn presets() {
        let present = ["spl", "sppt", "fppt", "gpu_boost"];
        assert!(preset_values("stock", PerfMode::Turbo, &present).unwrap().is_empty());
        let q = preset_values("quiet", PerfMode::Balanced, &present).unwrap();
        assert_eq!(q["spl"], 34);
        assert_eq!(q["gpu_boost"], 5);
        assert!(validate_limits(PerfMode::Balanced, &q, &present).is_ok());
        let m = preset_values("max", PerfMode::Silent, &present).unwrap();
        assert_eq!(m["fppt"], 100);
        assert!(validate_limits(PerfMode::Silent, &m, &present).is_ok());
        assert!(preset_values("ludicrous", PerfMode::Silent, &present).is_none());
    }

    #[test]
    fn boost_names() {
        for n in BOOST_MODES {
            assert_eq!(boost_name(boost_index(n).unwrap()), n);
        }
        assert_eq!(boost_name(4), "efficient");
        assert_eq!(boost_name(1), "aggressive");
    }

    #[test]
    fn curve_interp_and_rpm() {
        let pts: Vec<CurvePoint> = [(30, 0), (40, 10), (50, 20), (60, 35), (70, 45), (80, 60), (90, 80), (100, 100)]
            .iter()
            .map(|(t, p)| CurvePoint { temp: *t, pct: *p })
            .collect();
        assert_eq!(interp(&pts, 20.0), Some(0.0));
        assert_eq!(interp(&pts, 55.0), Some(27.5));
        assert_eq!(interp(&pts, 120.0), Some(100.0));
        let mut b = BTreeMap::new();
        b.insert(20u8, (2512.0, 5u32));
        b.insert(35u8, (3100.0, 4u32));
        assert!(rpm_table(Some(&b)).is_none());
        b.insert(50u8, (3700.0, 2u32)); // too few samples
        assert!(rpm_table(Some(&b)).is_none());
        b.insert(60u8, (4200.0, 9u32));
        assert_eq!(rpm_table(Some(&b)).unwrap(), vec![[20, 2510], [35, 3100], [60, 4200]]);
    }

    #[test]
    fn activity_classification() {
        let game = r"D:\SteamLibrary\steamapps\common\ELDEN RING\Game\eldenring.exe";
        let procs = vec![p(1, "svchost.exe", 30.0, None), p(2, "eldenring.exe", 20.0, Some(game)), p(3, "chrome.exe", 4.0, None)];
        let k = classify(&procs);
        assert_eq!((k.id.as_str(), k.kind.as_str(), k.label.as_str()), ("eldenring", "game", "eldenring"));
        let k = classify(&[p(1, "chrome.exe", 5.0, None)]);
        assert_eq!(k.kind, "browse");
        assert_eq!(classify(&[p(1, "svchost.exe", 50.0, None)]).kind, "idle");
        assert_eq!(classify(&[p(1, "xmrig.exe", 40.0, None), p(2, "Code.exe", 30.0, None)]).kind, "mining");
        assert!(is_miner("bzminer.exe") && !is_miner("chrome.exe"));
    }

    #[test]
    fn session_aggregation() {
        let mut s = Sessions::default();
        s.keys.push(SessKey { id: "code".into(), label: "VS Code".into(), app: Some("Code.exe".into()), exe: None, kind: "work".into() });
        s.keys.push(SessKey { id: "idle".into(), label: "Idle".into(), app: None, exe: None, kind: "idle".into() });
        for i in 0..90 {
            s.samples.push((i, 0, Some(60.0), None));
        }
        for i in 0..10 {
            s.samples.push((i, 1, Some(40.0), Some(35.0)));
        }
        let v = sessions_json_from(&s);
        let rows = v["sessions"].as_array().unwrap();
        assert_eq!(rows.len(), 1); // idle has < 15 samples
        assert_eq!(rows[0]["hours"], 1.5);
        assert_eq!(rows[0]["cpu_temp"], 60.0);
        assert!(rows[0]["gpu_temp"].is_null());
    }

    #[test]
    fn encodes_urls() {
        assert_eq!(url_encode(r"C:\A b\x.exe"), "C%3A%5CA%20b%5Cx.exe");
    }
}
