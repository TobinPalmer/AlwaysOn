//! `display` topic: internal panel brightness through WMI (WmiMonitorBrightness).
//! External monitors (DDC/CI) aren't covered; `brightness` cap is false when WMI has no panel.

use ao_core::actions::spec;
#[cfg_attr(target_os = "macos", allow(unused_imports))]
use ao_core::{cmd, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

/// macOS: built-in panel via DisplayServices.
#[cfg(target_os = "macos")]
async fn read_brightness() -> ApiResult<f32> {
    crate::util::blocking(crate::platform::display_brightness).await
}

#[cfg(target_os = "macos")]
pub async fn set_brightness(ctx: &Ctx, value: f32) -> ApiResult<f32> {
    let v = crate::util::blocking(move || crate::platform::set_display_brightness(value)).await?;
    ctx.hub().publish("display", json!({ "brightness": v }));
    Ok(v)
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
pub async fn set_brightness(ctx: &Ctx, value: f32) -> ApiResult<f32> {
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
    let v = pct as f32 / 100.0;
    ctx.hub().publish("display", json!({ "brightness": v }));
    Ok(v)
}

#[derive(Deserialize)]
struct Body {
    value: f32,
}

async fn get_display(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let b = read_brightness().await?;
    ctx.hub().publish("display", json!({ "brightness": b }));
    Ok(Json(json!({ "brightness": b })))
}

async fn post_brightness(State(ctx): State<Ctx>, Json(b): Json<Body>) -> ApiResult<Json<Value>> {
    let v = set_brightness(&ctx, b.value).await?;
    Ok(Json(json!({ "ok": true, "brightness": v })))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("brightness", false);
    ctx.actions().register(
        spec("display.set_brightness", "Set the screen brightness").args(json!({ "value": "0..1" })),
        |c, a: Value| async move {
            let v = a.get("value").and_then(|x| x.as_f64()).ok_or_else(|| ApiError::bad("value (0..1) required"))?;
            let v = set_brightness(&c, v as f32).await?;
            Ok(json!({ "brightness": v }))
        },
    );
    if !cfg!(any(windows, target_os = "macos")) {
        return;
    }
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut last: Option<f32> = None;
        let mut supported = false;
        for attempt in 0u32.. {
            match read_brightness().await {
                Ok(b) => {
                    if !supported {
                        supported = true;
                        ctx.set_cap("brightness", true);
                    }
                    if last != Some(b) {
                        ctx.hub().publish("display", json!({ "brightness": b }));
                        last = Some(b);
                    }
                }
                Err(e) => {
                    if !supported && attempt >= 2 {
                        tracing::info!("brightness unsupported: {e}");
                        return;
                    }
                }
            }
            let secs = if ctx.hub().receiver_count() > 0 { 20 } else { 300 };
            tokio::time::sleep(Duration::from_secs(if supported { secs } else { 30 })).await;
        }
    });
}

pub fn routes() -> ModRouter {
    Router::new().route("/display", get(get_display)).route("/display/brightness", post(post_brightness))
}
