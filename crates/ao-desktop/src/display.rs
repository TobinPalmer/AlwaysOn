//! `display` topic + `/display*`: internal panel brightness (WMI `WmiMonitorBrightness` on
//! Windows, DisplayServices on macOS), and on Windows the per-monitor superset: `monitors[]`
//! (CCD enumeration), external brightness over DDC/CI, refresh rate, HDR (Advanced Color) and an
//! "auto refresh" policy for the built-in panel (max Hz on AC, 60 Hz on battery).
//! NVIDIA Advanced Optimus has no public switch API → 501 + cap `advanced_optimus` false.

use ao_core::actions::spec;
#[cfg_attr(target_os = "macos", allow(unused_imports))]
use ao_core::{cmd, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;

use crate::platform::{self, DisplayInfo};
use crate::util::blocking;

/// macOS: built-in panel via DisplayServices.
#[cfg(target_os = "macos")]
async fn read_brightness() -> ApiResult<f32> {
    blocking(platform::display_brightness).await
}

#[cfg(target_os = "macos")]
async fn write_brightness(value: f32) -> ApiResult<f32> {
    blocking(move || platform::set_display_brightness(value)).await
}

#[cfg(not(target_os = "macos"))]
async fn read_brightness() -> ApiResult<f32> {
    if !cfg!(windows) {
        return Err(ApiError::unsupported("brightness"));
    }
    let o = cmd::powershell(
        "(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1).CurrentBrightness",
        Duration::from_secs(15),
    )
    .await;
    let v: f32 = o.stdout.trim().parse().map_err(|_| ApiError::unsupported(format!("no WMI brightness ({})", o.stderr.trim())))?;
    Ok((v / 100.0).clamp(0.0, 1.0))
}

#[cfg(not(target_os = "macos"))]
async fn write_brightness(value: f32) -> ApiResult<f32> {
    if !cfg!(windows) {
        return Err(ApiError::unsupported("brightness"));
    }
    let pct = (value.clamp(0.0, 1.0) * 100.0).round() as u32;
    let o = cmd::powershell(
        &format!("Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{{Timeout=0;Brightness=[byte]{pct}}} | Out-Null"),
        Duration::from_secs(15),
    )
    .await;
    if !o.ok() {
        return Err(ApiError::internal(format!("set brightness failed: {}", o.stderr.trim())));
    }
    Ok(pct as f32 / 100.0)
}

/// Built-in panel brightness (0..1). Publishes the full `display` topic afterwards.
pub async fn set_brightness(ctx: &Ctx, value: f32) -> ApiResult<f32> {
    let v = write_brightness(value).await?;
    publish(ctx, Some(v)).await;
    Ok(v)
}

// ------------------------------------------------------------------ pure helpers

/// Refresh rates offered at `w`×`h` and `bpp` (mode list = `(w, h, bpp, hz)`), ascending, unique.
/// Hz ≤ 1 means "hardware default" and is skipped.
pub(crate) fn refresh_modes(all: &[(u32, u32, u32, u32)], w: u32, h: u32, bpp: u32) -> Vec<u32> {
    let mut v: Vec<u32> = all.iter().filter(|m| m.0 == w && m.1 == h && m.2 == bpp && m.3 > 1).map(|m| m.3).collect();
    v.sort_unstable();
    v.dedup();
    v
}

/// 0..1 → raw VCP value for a monitor whose maximum is `max`.
pub(crate) fn ddc_raw(value: f32, max: u32) -> u32 {
    ((value.clamp(0.0, 1.0) * max as f32).round() as u32).min(max)
}

/// Auto-refresh policy: highest rate on AC; on battery 60 Hz, else the lowest rate ≥ 48 Hz, else the lowest.
pub(crate) fn auto_hz_target(modes: &[u32], plugged: bool) -> Option<u32> {
    if plugged {
        return modes.iter().copied().max();
    }
    if modes.contains(&60) {
        return Some(60);
    }
    modes.iter().copied().filter(|&m| m >= 48).min().or_else(|| modes.iter().copied().min())
}

/// `monitor` arg → display: none → built-in, else primary, else first; else id (`DISPLAY2`,
/// `\\.\DISPLAY2`) or name, case-insensitive.
pub(crate) fn pick<'a>(list: &'a [DisplayInfo], monitor: Option<&str>) -> ApiResult<&'a DisplayInfo> {
    let found = match monitor.map(str::trim).filter(|m| !m.is_empty()) {
        None => list.iter().find(|m| m.internal).or_else(|| list.iter().find(|m| m.primary)).or(list.first()),
        Some(q) => {
            let q = q.trim_start_matches(r"\\.\");
            list.iter().find(|m| m.id.eq_ignore_ascii_case(q)).or_else(|| list.iter().find(|m| m.name.eq_ignore_ascii_case(q)))
        }
    };
    found.ok_or_else(|| ApiError::NotFound(format!("no monitor {}", monitor.unwrap_or("connected"))))
}

// ------------------------------------------------------------------ state

#[derive(Serialize, Deserialize, Default, Clone)]
struct Saved {
    #[serde(default)]
    auto_refresh: bool,
}

#[derive(Default)]
struct DisplayState {
    /// Last DDC/CI reading per external monitor id (None = doesn't answer).
    ddc: HashMap<String, Option<f32>>,
    saved: Option<Saved>,
    /// Power source the auto-refresh policy last acted on.
    last_plugged: Option<bool>,
}

fn state() -> &'static Mutex<DisplayState> {
    static S: OnceLock<Mutex<DisplayState>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn saved(ctx: &Ctx) -> Saved {
    let mut st = state().lock();
    if st.saved.is_none() {
        let path = ctx.paths().data.join("display.json");
        st.saved = Some(std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default());
    }
    st.saved.clone().unwrap_or_default()
}

fn save(ctx: &Ctx, s: Saved) -> ApiResult<()> {
    let path = ctx.paths().data.join("display.json");
    std::fs::write(&path, serde_json::to_vec_pretty(&s).unwrap_or_default()).map_err(|e| ApiError::internal(format!("saving {}: {e}", path.display())))?;
    state().lock().saved = Some(s);
    Ok(())
}

fn plugged(ctx: &Ctx) -> Option<bool> {
    ctx.hub().latest("system").and_then(|s| s.get("battery").and_then(|b| b.get("plugged")).and_then(|p| p.as_bool()))
}

async fn displays() -> ApiResult<Vec<DisplayInfo>> {
    blocking(platform::displays).await
}

/// Full `display` payload. `fresh_ddc` re-reads external monitors over DDC/CI (slow); otherwise
/// cached readings are used (monitors never read are read once). `panel` = known built-in brightness.
async fn config(ctx: &Ctx, fresh_ddc: bool, panel: Option<f32>) -> ApiResult<Value> {
    let (panel, panel_err) = match panel {
        Some(v) => (Some(v), None),
        None => match read_brightness().await {
            Ok(v) => (Some(v), None),
            Err(e) => (None, Some(e)),
        },
    };
    let list = match displays().await {
        Ok(l) => l,
        Err(e) => {
            // No per-monitor support (macOS / Linux): the original brightness-only payload.
            return match (panel, panel_err) {
                (Some(b), _) => Ok(json!({ "brightness": b })),
                (None, Some(pe)) => Err(if matches!(e, ApiError::Unsupported(_)) { pe } else { e }),
                (None, None) => Err(e),
            };
        }
    };
    let auto = saved(ctx).auto_refresh;
    let mut monitors = Vec::with_capacity(list.len());
    for m in &list {
        let (brightness, via) = if m.internal {
            (panel, panel.map(|_| "wmi"))
        } else {
            let cached = state().lock().ddc.get(&m.id).copied();
            let v = match cached {
                Some(v) if !fresh_ddc => v,
                _ => {
                    let id = m.id.clone();
                    let v = blocking(move || platform::display_ddc_brightness(&id)).await.ok();
                    state().lock().ddc.insert(m.id.clone(), v);
                    v
                }
            };
            (v, v.map(|_| "ddc"))
        };
        monitors.push(json!({
            "id": m.id, "name": m.name, "internal": m.internal, "primary": m.primary,
            "width": m.width, "height": m.height,
            // Not read from EDID (yet): honest nulls.
            "size_in": null, "panel": null, "vrr": null,
            "brightness": brightness.map(|b| (b * 100.0).round() / 100.0), "brightness_via": via,
            "hz": m.hz, "modes": m.modes,
            "hdr_supported": m.hdr_supported, "hdr": m.hdr,
            "auto_hz": if m.internal { Some(auto) } else { None },
        }));
    }
    let any_hdr = list.iter().any(|m| m.hdr_supported);
    ctx.set_cap("display_modes", !list.is_empty());
    ctx.set_cap("hdr", any_hdr);
    Ok(json!({ "brightness": panel, "monitors": monitors, "advanced_optimus": null }))
}

async fn publish(ctx: &Ctx, panel: Option<f32>) {
    if let Ok(v) = config(ctx, false, panel).await {
        ctx.hub().publish("display", v);
    }
}

/// Apply the auto-refresh policy to the built-in panel now (if enabled and the power source is known).
async fn apply_auto(ctx: &Ctx, force: bool) -> ApiResult<Option<u32>> {
    if !saved(ctx).auto_refresh {
        return Ok(None);
    }
    let Some(p) = plugged(ctx) else { return Ok(None) };
    if !force && state().lock().last_plugged == Some(p) {
        return Ok(None);
    }
    state().lock().last_plugged = Some(p);
    let list = displays().await?;
    let Some(m) = list.iter().find(|m| m.internal) else { return Ok(None) };
    let Some(hz) = auto_hz_target(&m.modes, p) else { return Ok(None) };
    if hz == m.hz {
        return Ok(None);
    }
    let id = m.id.clone();
    blocking(move || platform::set_display_refresh(&id, hz)).await?;
    tracing::info!("auto refresh: built-in display → {hz} Hz ({})", if p { "plugged in" } else { "on battery" });
    Ok(Some(hz))
}

// ------------------------------------------------------------------ routes

#[derive(Deserialize)]
struct BrightnessBody {
    value: f32,
    monitor: Option<String>,
}

#[derive(Deserialize)]
struct RefreshBody {
    hz: f64,
    monitor: Option<String>,
}

#[derive(Deserialize)]
struct HdrBody {
    on: bool,
    monitor: Option<String>,
}

#[derive(Deserialize)]
struct EnabledBody {
    enabled: bool,
    monitor: Option<String>,
}

async fn get_display(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let v = config(&ctx, true, None).await?;
    ctx.hub().publish("display", v.clone());
    Ok(Json(v))
}

async fn post_brightness(State(ctx): State<Ctx>, Json(b): Json<BrightnessBody>) -> ApiResult<Json<Value>> {
    if !b.value.is_finite() {
        return Err(ApiError::bad("value must be 0..1"));
    }
    let Some(mon) = b.monitor.filter(|m| !m.trim().is_empty()) else {
        let v = set_brightness(&ctx, b.value).await?;
        return Ok(Json(json!({ "ok": true, "brightness": v })));
    };
    let list = displays().await?;
    let m = pick(&list, Some(&mon))?.clone();
    if m.internal {
        let v = set_brightness(&ctx, b.value).await?;
        return Ok(Json(json!({ "ok": true, "brightness": v, "monitor": m.id })));
    }
    let id = m.id.clone();
    let value = b.value;
    let v = blocking(move || platform::set_display_ddc_brightness(&id, value)).await.map_err(|e| match e {
        ApiError::Unsupported(_) => ApiError::unsupported(format!("{} can't be dimmed from here (no DDC/CI)", m.name)),
        e => e,
    })?;
    let v = (v * 100.0).round() / 100.0;
    state().lock().ddc.insert(m.id.clone(), Some(v));
    publish(&ctx, None).await;
    Ok(Json(json!({ "ok": true, "brightness": v, "monitor": m.id })))
}

async fn set_refresh(ctx: &Ctx, monitor: Option<&str>, hz: f64) -> ApiResult<Value> {
    if !hz.is_finite() || !(1.0..=1000.0).contains(&hz) {
        return Err(ApiError::bad("hz must be a refresh rate"));
    }
    let list = displays().await?;
    let m = pick(&list, monitor)?.clone();
    let hz = hz.round() as u32;
    if !m.modes.contains(&hz) {
        return Err(ApiError::bad(format!("{} doesn't support {hz} Hz at this resolution", m.name)));
    }
    blocking(move || platform::set_display_refresh(&m.id, hz)).await?;
    let v = config(ctx, false, None).await?;
    ctx.hub().publish("display", v.clone());
    Ok(v)
}

async fn set_hdr(ctx: &Ctx, monitor: Option<&str>, on: bool) -> ApiResult<Value> {
    let list = displays().await?;
    let m = pick(&list, monitor)?.clone();
    if !m.hdr_supported {
        return Err(ApiError::unsupported(format!("{} doesn't support HDR", m.name)));
    }
    blocking(move || platform::set_display_hdr(&m.id, on)).await?;
    let v = config(ctx, false, None).await?;
    ctx.hub().publish("display", v.clone());
    Ok(v)
}

async fn set_auto(ctx: &Ctx, monitor: Option<&str>, enabled: bool) -> ApiResult<Value> {
    let list = displays().await?;
    let m = pick(&list, monitor)?;
    if !m.internal {
        return Err(ApiError::unsupported(format!("{} has no panel power saver (built-in display only)", m.name)));
    }
    save(ctx, Saved { auto_refresh: enabled })?;
    if enabled {
        if let Err(e) = apply_auto(ctx, true).await {
            tracing::warn!("auto refresh: {e}");
        }
    }
    let v = config(ctx, false, None).await?;
    ctx.hub().publish("display", v.clone());
    Ok(v)
}

async fn post_refresh(State(ctx): State<Ctx>, Json(b): Json<RefreshBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_refresh(&ctx, b.monitor.as_deref(), b.hz).await?))
}

async fn post_hdr(State(ctx): State<Ctx>, Json(b): Json<HdrBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_hdr(&ctx, b.monitor.as_deref(), b.on).await?))
}

async fn post_auto_refresh(State(ctx): State<Ctx>, Json(b): Json<EnabledBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set_auto(&ctx, b.monitor.as_deref(), b.enabled).await?))
}

async fn post_advanced_optimus() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported("switching NVIDIA Advanced Optimus (no public API; use the NVIDIA Control Panel's Display mode)"))
}

fn monitor_arg(a: &Value) -> Option<&str> {
    a.get("monitor").and_then(|m| m.as_str())
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("brightness", false);
    ctx.set_cap("display_modes", false);
    ctx.set_cap("hdr", false);
    ctx.set_cap("advanced_optimus", false);
    let a = ctx.actions();
    a.register(
        spec("display.set_brightness", "Set the screen brightness").args(json!({ "value": "0..1", "monitor": "string? (default: built-in display)" })),
        |c, a: Value| async move {
            let v = a.get("value").and_then(|x| x.as_f64()).ok_or_else(|| ApiError::bad("value (0..1) required"))?;
            let Json(r) = post_brightness(State(c), Json(BrightnessBody { value: v as f32, monitor: monitor_arg(&a).map(String::from) })).await?;
            Ok(r)
        },
    );
    a.register(spec("display.set_refresh", "Set a monitor's refresh rate").args(json!({ "monitor": "string?", "hz": "number" })), |c, a: Value| async move {
        let hz = a.get("hz").and_then(|x| x.as_f64()).ok_or_else(|| ApiError::bad("hz required"))?;
        set_refresh(&c, monitor_arg(&a), hz).await
    });
    a.register(spec("display.set_hdr", "Turn HDR on or off").args(json!({ "monitor": "string?", "on": "bool" })), |c, a: Value| async move {
        let on = a.get("on").and_then(|x| x.as_bool()).ok_or_else(|| ApiError::bad("on (bool) required"))?;
        set_hdr(&c, monitor_arg(&a), on).await
    });
    a.register(
        spec("display.set_auto_refresh", "Built-in display: highest refresh rate on AC, 60 Hz on battery").args(json!({ "enabled": "bool" })),
        |c, a: Value| async move {
            let on = a.get("enabled").and_then(|x| x.as_bool()).ok_or_else(|| ApiError::bad("enabled (bool) required"))?;
            set_auto(&c, None, on).await
        },
    );
    if !cfg!(any(windows, target_os = "macos")) {
        return;
    }
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut last: Option<Value> = None;
        let mut supported = false;
        let mut tick = 0u64;
        for attempt in 0u32.. {
            match config(&ctx, false, None).await {
                Ok(v) => {
                    supported = true;
                    ctx.set_cap("brightness", v.get("brightness").is_some_and(|b| !b.is_null()));
                    if last.as_ref() != Some(&v) {
                        ctx.hub().publish("display", v.clone());
                        last = Some(v);
                    }
                }
                Err(e) => {
                    if !supported && attempt >= 2 {
                        tracing::info!("display unsupported: {e}");
                        return;
                    }
                }
            }
            // Auto refresh reacts within ~15 s of plugging / unplugging.
            let secs = if !supported { 30 } else if ctx.hub().receiver_count() > 0 { 20 } else { 300 };
            let mut waited = 0;
            while waited < secs {
                tokio::time::sleep(Duration::from_secs(15.min(secs - waited))).await;
                waited += 15;
                match apply_auto(&ctx, false).await {
                    Ok(Some(_)) => {
                        last = None; // force a publish
                        break;
                    }
                    Ok(None) => {}
                    Err(e) => tracing::warn!("auto refresh: {e}"),
                }
            }
            tick += 1;
            // Re-read DDC/CI (externals can be adjusted on the monitor itself) every ~10 polls.
            if tick.is_multiple_of(10) {
                state().lock().ddc.clear();
            }
        }
    });
}

pub fn routes() -> ModRouter {
    Router::new()
        .route("/display", get(get_display))
        .route("/display/brightness", post(post_brightness))
        .route("/display/refresh", post(post_refresh))
        .route("/display/hdr", post(post_hdr))
        .route("/display/auto-refresh", post(post_auto_refresh))
        .route("/display/advanced-optimus", post(post_advanced_optimus))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(id: &str, name: &str, internal: bool, primary: bool) -> DisplayInfo {
        DisplayInfo { id: id.into(), name: name.into(), internal, primary, width: 2560, height: 1600, hz: 240, modes: vec![60, 240], hdr_supported: false, hdr: false }
    }

    #[test]
    fn modes() {
        let all = [(2560, 1600, 32, 240), (2560, 1600, 32, 60), (2560, 1600, 32, 60), (1920, 1080, 32, 120), (2560, 1600, 16, 165), (2560, 1600, 32, 1)];
        assert_eq!(refresh_modes(&all, 2560, 1600, 32), vec![60, 240]);
        assert!(refresh_modes(&all, 800, 600, 32).is_empty());
    }

    #[test]
    fn ddc_scale() {
        assert_eq!(ddc_raw(0.5, 100), 50);
        assert_eq!(ddc_raw(1.7, 100), 100);
        assert_eq!(ddc_raw(-1.0, 100), 0);
        assert_eq!(ddc_raw(0.33, 255), 84);
    }

    #[test]
    fn auto_policy() {
        assert_eq!(auto_hz_target(&[60, 165, 240], true), Some(240));
        assert_eq!(auto_hz_target(&[60, 165, 240], false), Some(60));
        assert_eq!(auto_hz_target(&[48, 120, 240], false), Some(48));
        assert_eq!(auto_hz_target(&[30, 120], false), Some(120));
        assert_eq!(auto_hz_target(&[30], false), Some(30));
        assert_eq!(auto_hz_target(&[], true), None);
    }

    #[test]
    fn pick_monitor() {
        let l = vec![d("DISPLAY2", "LG UltraGear", false, true), d("DISPLAY1", "Built-in Display", true, false)];
        assert_eq!(pick(&l, None).unwrap().id, "DISPLAY1");
        assert_eq!(pick(&l, Some("display2")).unwrap().id, "DISPLAY2");
        assert_eq!(pick(&l, Some(r"\\.\DISPLAY2")).unwrap().id, "DISPLAY2");
        assert_eq!(pick(&l, Some("lg ultragear")).unwrap().id, "DISPLAY2");
        assert!(pick(&l, Some("DISPLAY9")).is_err());
        let ext = vec![d("DISPLAY3", "A", false, false), d("DISPLAY4", "B", false, true)];
        assert_eq!(pick(&ext, Some(" ")).unwrap().id, "DISPLAY4");
        assert!(pick(&[], None).is_err());
    }
}
