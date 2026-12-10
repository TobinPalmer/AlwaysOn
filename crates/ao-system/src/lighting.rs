//! Keyboard lighting (`GET/POST /lighting`, topic `lighting`, action `lighting.set`).
//!
//! What's real: the keyboard backlight **level** (0-3) through the ASUS ATKACPI device on Windows
//! (`/sys/class/leds/*::kbd_backlight` on Linux) and an agent-side "off on battery" rule. Aura
//! effects and colours on Zephyrus models go through the Aura USB HID protocol, which isn't
//! implemented, so only `static` (on) and `off` are offered and colour/speed/effect changes are 501.
//! Slash / AniMe lid lighting (`POST /lighting/lid`) is 501 for the same reason.
use std::path::PathBuf;
use std::time::Duration;

use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use once_cell::sync::{Lazy, OnceCell};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::platform;
use crate::util::{args, blocking, load_json, save_json};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Saved {
    /// Last level set while "on" (what `mode: static` restores).
    on_level: u8,
    battery_off: bool,
    /// Level to restore on AC after the battery rule switched the backlight off.
    #[serde(default)]
    restore_on_ac: Option<u8>,
}

impl Default for Saved {
    fn default() -> Self {
        Self { on_level: 2, battery_off: false, restore_on_ac: None }
    }
}

static SAVED: Lazy<Mutex<Saved>> = Lazy::new(Default::default);
static PATH: OnceCell<PathBuf> = OnceCell::new();
static SUPPORTED: OnceCell<bool> = OnceCell::new();

fn persist() {
    if let Some(p) = PATH.get() {
        save_json(p, &*SAVED.lock());
    }
}

fn state(level: Option<u8>) -> Value {
    let s = SAVED.lock().clone();
    let lvl = level.unwrap_or(0);
    json!({
        "supported": level.is_some(),
        "zones": 1,
        "mode": if lvl == 0 { "off" } else { "static" },
        "modes": ["static", "off"],
        "color": "#ffffff",
        "color_supported": false,
        "brightness": lvl,
        "speed": "medium",
        "battery_off": s.battery_off,
        "lid": Value::Null,
    })
}

async fn read_level() -> Option<u8> {
    blocking(|| Ok(platform::kbd_backlight())).await.ok().flatten()
}

async fn write_level(level: u8) -> Result<(), ApiError> {
    blocking(move || platform::set_kbd_backlight(level)).await
}

async fn current(ctx: &Ctx) -> Value {
    let v = state(read_level().await);
    ctx.hub().publish("lighting", &v);
    v
}

#[derive(Debug, Default, Deserialize)]
struct SetBody {
    mode: Option<String>,
    color: Option<String>,
    brightness: Option<f64>,
    speed: Option<String>,
    battery_off: Option<bool>,
}

/// Validate a body and work out the level to write (`None` = leave the level alone).
fn plan(b: &SetBody, on_level: u8) -> Result<Option<u8>, ApiError> {
    if b.color.as_deref().is_some_and(|c| !c.eq_ignore_ascii_case("#ffffff")) {
        return Err(ApiError::unsupported("keyboard colour (needs the Aura USB protocol, not implemented)"));
    }
    if b.speed.is_some() {
        return Err(ApiError::unsupported("lighting effect speed (needs the Aura USB protocol, not implemented)"));
    }
    let mut level = None;
    match b.mode.as_deref() {
        None => {}
        Some("off") => level = Some(0),
        Some("static") => level = Some(on_level.clamp(1, 3)),
        Some(m @ ("breathing" | "cycle" | "rainbow" | "strobe")) => {
            return Err(ApiError::unsupported(format!("lighting effect '{m}' (needs the Aura USB protocol, not implemented)")))
        }
        Some(m) => return Err(ApiError::bad(format!("unknown mode {m}"))),
    }
    if let Some(n) = b.brightness {
        if !(n == 0.0 || n == 1.0 || n == 2.0 || n == 3.0) {
            return Err(ApiError::bad("brightness must be 0-3"));
        }
        level = Some(n as u8);
    }
    Ok(level)
}

async fn set(ctx: &Ctx, b: SetBody) -> Result<Value, ApiError> {
    if !SUPPORTED.get().copied().unwrap_or(false) {
        return Err(ApiError::unsupported("keyboard backlight control on this PC"));
    }
    let on_level = SAVED.lock().on_level;
    let level = plan(&b, on_level)?;
    if let Some(l) = level {
        write_level(l).await?;
        let mut s = SAVED.lock();
        if l > 0 {
            s.on_level = l;
        }
        // A manual change wins over the battery rule's pending restore.
        s.restore_on_ac = None;
    }
    if let Some(off) = b.battery_off {
        SAVED.lock().battery_off = off;
    }
    persist();
    let v = state(read_level().await.or(level));
    ctx.hub().publish("lighting", &v);
    Ok(v)
}

async fn get_lighting(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(current(&ctx).await))
}

async fn post_lighting(State(ctx): State<Ctx>, Json(b): Json<SetBody>) -> ApiResult<Json<Value>> {
    Ok(Json(set(&ctx, b).await?))
}

async fn post_lid() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported("lid lighting (Slash / AniMe need the ASUS USB protocol, not implemented)"))
}

pub fn router() -> ModRouter {
    axum::Router::new().route("/lighting", get(get_lighting).post(post_lighting)).route("/lighting/lid", post(post_lid))
}

/// The battery rule: off when unplugged (remembering the level), back on AC.
async fn battery_rule(ctx: &Ctx, plugged: bool) {
    let (battery_off, restore) = {
        let s = SAVED.lock();
        (s.battery_off, s.restore_on_ac)
    };
    if !plugged && battery_off && restore.is_none() {
        let Some(l) = read_level().await.filter(|l| *l > 0) else { return };
        if write_level(0).await.is_ok() {
            SAVED.lock().restore_on_ac = Some(l);
            persist();
            current(ctx).await;
        }
    } else if plugged {
        if let Some(l) = restore {
            if write_level(l).await.is_ok() {
                SAVED.lock().restore_on_ac = None;
                persist();
                current(ctx).await;
            }
        }
    }
}

pub fn start(ctx: &Ctx) {
    let path = ctx.paths().sub("system").join("lighting.json");
    *SAVED.lock() = load_json(&path).unwrap_or_default();
    let _ = PATH.set(path);
    let ctx = ctx.clone();
    ctx.actions().register(
        ao_core::actions::spec("lighting.set", "Set the keyboard backlight (level 0-3, on/off, off on battery)").args(json!({
            "mode": "static|off (optional)", "brightness": "0-3 (optional)", "battery_off": "bool (optional)"
        })),
        |ctx, v| async move { set(&ctx, args(v)?).await },
    );
    ctx.set_cap("lid_lighting", false);
    tokio::spawn(async move {
        let ok = read_level().await.is_some();
        let _ = SUPPORTED.set(ok);
        ctx.set_cap("lighting", ok);
        if !ok {
            return;
        }
        let mut last_plugged: Option<bool> = None;
        loop {
            let plugged = crate::telemetry::latest().and_then(|s| s.battery).map(|b| b.plugged);
            if let Some(p) = plugged {
                if last_plugged != Some(p) {
                    battery_rule(&ctx, p).await;
                    last_plugged = Some(p);
                }
            }
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(v: Value) -> SetBody {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn plans() {
        assert_eq!(plan(&body(json!({"brightness": 3})), 2).unwrap(), Some(3));
        assert_eq!(plan(&body(json!({"mode": "off"})), 2).unwrap(), Some(0));
        assert_eq!(plan(&body(json!({"mode": "static"})), 0).unwrap(), Some(1));
        assert_eq!(plan(&body(json!({"mode": "static"})), 3).unwrap(), Some(3));
        assert_eq!(plan(&body(json!({"battery_off": true})), 2).unwrap(), None);
        assert!(matches!(plan(&body(json!({"brightness": 4})), 2), Err(ApiError::BadRequest(_))));
        assert!(matches!(plan(&body(json!({"mode": "rainbow"})), 2), Err(ApiError::Unsupported(_))));
        assert!(matches!(plan(&body(json!({"color": "#ff0000"})), 2), Err(ApiError::Unsupported(_))));
        assert!(matches!(plan(&body(json!({"mode": "nope"})), 2), Err(ApiError::BadRequest(_))));
    }
}
