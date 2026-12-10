//! VPN lockout guard: a change made from the phone (`revert_after_s` on `/vpn/connect`,
//! `/vpn/tailscale/down`, `/vpn/tailscale/exit-node`) is undone on the PC unless the phone confirms
//! it in time (`POST /vpn/revert/{token}/keep`), so a change that cuts the phone off heals itself.
//! Pending tickets persist in `<data>/extras/vpn_revert.json`; after an agent restart overdue ones
//! still run.
use crate::{tailscale, vpn};
use ao_core::timeline::Level;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::Json;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

/// Longest guard the phone can ask for.
pub const MAX_S: f64 = 600.0;
/// Overdue tickets found at startup wait this long so the network stack can settle first.
const RESTORE_GRACE_MS: i64 = 10_000;

/// What to run when the change isn't kept.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Undo {
    /// Disconnect the VPN that was just connected.
    Disconnect { name: Option<String> },
    /// Turn Tailscale back on and restore the exit node it had.
    TailscaleOn { exit: Option<String> },
    /// Put back the previous exit node (None = no exit node).
    ExitNode { id: Option<String> },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Ticket {
    /// `connect` | `ts-off` | `exit` (the web `GuardKind`)
    kind: String,
    label: String,
    at: i64,
    undo: Undo,
}

struct St {
    tickets: Mutex<BTreeMap<String, Ticket>>,
    file: PathBuf,
}

static STATE: OnceLock<St> = OnceLock::new();

/// `revert_after_s` → guard length in ms (None = no guard), capped at [`MAX_S`].
pub fn delay_ms(revert_after_s: Option<f64>) -> Option<i64> {
    let s = revert_after_s.filter(|s| s.is_finite() && *s > 0.0)?;
    Some((s.min(MAX_S) * 1000.0).round() as i64)
}

fn save(s: &St) {
    let v = s.tickets.lock().clone();
    if let Err(e) = crate::steps::save_json(&s.file, &v) {
        tracing::warn!("vpn revert: save failed: {e}");
    }
}

fn take(token: &str) -> Option<Ticket> {
    let s = STATE.get()?;
    let t = s.tickets.lock().remove(token);
    if t.is_some() {
        save(s);
    }
    t
}

fn spawn_timer(ctx: Ctx, token: String, at: i64) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis((at - now_ms()).max(0) as u64)).await;
        if let Some(t) = take(&token) {
            run_undo(&ctx, &t, true).await.ok();
        }
    });
}

/// Arm a guard for a change that just happened. Returns `{revert_token, revert_at_ms}` to merge
/// into the response, or None when the request didn't ask for one.
pub fn arm(ctx: &Ctx, revert_after_s: Option<f64>, kind: &str, label: &str, undo: Undo) -> Option<Value> {
    let delay = delay_ms(revert_after_s)?;
    let s = STATE.get()?;
    let token = format!("rv_{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    let at = now_ms() + delay;
    s.tickets.lock().insert(token.clone(), Ticket { kind: kind.into(), label: label.into(), at, undo });
    save(s);
    spawn_timer(ctx.clone(), token.clone(), at);
    Some(json!({"revert_token": token, "revert_at_ms": at}))
}

/// Merge a ticket (if any) into an object response.
pub fn merge(mut v: Value, ticket: Option<Value>) -> Value {
    if let (Some(o), Some(Value::Object(t))) = (v.as_object_mut(), ticket) {
        o.extend(t);
    }
    v
}

async fn run_undo(ctx: &Ctx, t: &Ticket, auto: bool) -> ApiResult<Value> {
    let r = match &t.undo {
        Undo::Disconnect { name } => vpn::disconnect(ctx, name.clone()).await,
        Undo::TailscaleOn { exit } => match tailscale::set_running(ctx, true).await {
            Ok(v) => match exit {
                Some(id) => tailscale::set_exit_node(ctx, Some(id.clone())).await,
                None => Ok(v),
            },
            Err(e) => Err(e),
        },
        Undo::ExitNode { id } => tailscale::set_exit_node(ctx, id.clone()).await,
    };
    match &r {
        Ok(_) if auto => ctx.timeline().push("vpn", Level::Warning, format!("Undid “{}”: it wasn’t confirmed from the phone in time", t.label), None),
        Ok(_) => ctx.timeline().info("vpn", format!("Undid “{}” from the phone", t.label)),
        Err(e) => ctx.timeline().push("vpn", Level::Error, format!("Couldn’t undo “{}”: {e}", t.label), None),
    }
    r
}

/// `GET /vpn/revert` → `{pending: [{token, kind, label, revert_at_ms}]}` (soonest first).
async fn h_list() -> Json<Value> {
    let mut v: Vec<(String, Ticket)> = STATE.get().map(|s| s.tickets.lock().clone().into_iter().collect()).unwrap_or_default();
    v.sort_by_key(|(_, t)| t.at);
    let pending: Vec<Value> = v.into_iter().map(|(token, t)| json!({"token": token, "kind": t.kind, "label": t.label, "revert_at_ms": t.at})).collect();
    Json(json!({"pending": pending}))
}

/// `POST /vpn/revert/{token}/keep|undo` → `{ok}`.
async fn h_act(State(ctx): State<Ctx>, Path((token, action)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    if action != "keep" && action != "undo" {
        return Err(ApiError::bad("action must be keep or undo"));
    }
    let t = take(&token).ok_or_else(|| ApiError::NotFound("That change was already undone".into()))?;
    if action == "undo" {
        run_undo(&ctx, &t, false).await?;
    }
    Ok(Json(json!({"ok": true})))
}

pub fn router() -> ModRouter {
    axum::Router::new().route("/vpn/revert", get(h_list)).route("/vpn/revert/{token}/{action}", post(h_act))
}

pub fn start(ctx: &Ctx) {
    let file = ctx.paths().sub("extras").join("vpn_revert.json");
    let tickets: BTreeMap<String, Ticket> = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let restore: Vec<(String, i64)> = tickets.iter().map(|(k, t)| (k.clone(), t.at)).collect();
    if STATE.set(St { tickets: Mutex::new(tickets), file }).is_err() {
        return;
    }
    ctx.set_cap("vpn_revert", true);
    let floor = now_ms() + RESTORE_GRACE_MS;
    for (token, at) in restore {
        spawn_timer(ctx.clone(), token, at.max(floor));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revert_delay_and_merge() {
        assert_eq!(delay_ms(None), None);
        assert_eq!(delay_ms(Some(0.0)), None);
        assert_eq!(delay_ms(Some(-5.0)), None);
        assert_eq!(delay_ms(Some(f64::NAN)), None);
        assert_eq!(delay_ms(Some(30.0)), Some(30_000));
        assert_eq!(delay_ms(Some(5000.0)), Some(600_000));
        let v = merge(json!({"ok": true}), Some(json!({"revert_token": "rv_1", "revert_at_ms": 5})));
        assert_eq!(v, json!({"ok": true, "revert_token": "rv_1", "revert_at_ms": 5}));
        assert_eq!(merge(json!({"ok": true}), None), json!({"ok": true}));
        let u: Undo = serde_json::from_value(json!({"op": "tailscale_on", "exit": "nHome"})).unwrap();
        assert_eq!(u, Undo::TailscaleOn { exit: Some("nHome".into()) });
    }
}
