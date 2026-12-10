//! Shared "list of actions" runner used by automations and shortcuts.
use ao_core::{now_ms, Ctx};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Step {
    /// Action id from `GET /actions` (e.g. `audio.set_volume`).
    pub action: String,
    #[serde(default = "empty_obj")]
    pub args: Value,
    /// Wait before running this step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delay_s: Option<f64>,
    /// Keep going when this step fails (default: stop).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub continue_on_error: bool,
}

pub fn empty_obj() -> Value {
    json!({})
}

pub fn step(action: &str, args: Value) -> Step {
    Step { action: action.into(), args, delay_s: None, continue_on_error: false }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepResult {
    pub action: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunResult {
    pub ok: bool,
    pub ts: i64,
    pub duration_ms: i64,
    /// What started the run (`manual`, `schedule 01:00`, `system.gpu.0.temp_c = 87 > 85`…).
    pub reason: String,
    pub steps: Vec<StepResult>,
}

/// Steps that reference dangerous actions.
pub fn dangerous_steps(ctx: &Ctx, steps: &[Step]) -> Vec<String> {
    steps.iter().filter(|s| ctx.actions().spec(&s.action).is_some_and(|sp| sp.dangerous)).map(|s| s.action.clone()).collect()
}

/// Unknown action ids (not registered by any module).
pub fn unknown_steps(ctx: &Ctx, steps: &[Step]) -> Vec<String> {
    steps.iter().filter(|s| ctx.actions().spec(&s.action).is_none()).map(|s| s.action.clone()).collect()
}

/// Ids that would recurse into the caller (`automation.run` inside an automation etc.) are rejected.
pub async fn run_steps(ctx: &Ctx, steps: &[Step], allow_dangerous: bool, reason: &str, forbid: &[&str]) -> RunResult {
    let t0 = now_ms();
    let mut out = Vec::with_capacity(steps.len());
    let mut ok = true;
    for s in steps {
        if let Some(d) = s.delay_s.filter(|d| *d > 0.0) {
            tokio::time::sleep(Duration::from_secs_f64(d.min(3600.0))).await;
        }
        let r = if forbid.contains(&s.action.as_str()) {
            Err(format!("{} cannot be used here", s.action))
        } else {
            match ctx.actions().spec(&s.action) {
                None => Err(format!("unknown action {}", s.action)),
                Some(sp) if sp.dangerous && !allow_dangerous => Err(format!("{} is a dangerous action and this sequence is not allowed to run it", s.action)),
                Some(_) => {
                    let args = if s.args.is_null() { json!({}) } else { s.args.clone() };
                    ctx.actions().run(ctx.clone(), &s.action, args).await.map_err(|e| e.to_string())
                }
            }
        };
        let step_ok = r.is_ok();
        out.push(match r {
            Ok(v) => StepResult { action: s.action.clone(), ok: true, result: Some(v), error: None },
            Err(e) => StepResult { action: s.action.clone(), ok: false, result: None, error: Some(e) },
        });
        if !step_ok {
            ok = false;
            if !s.continue_on_error {
                break;
            }
        }
    }
    RunResult { ok, ts: t0, duration_ms: now_ms() - t0, reason: reason.to_string(), steps: out }
}

/// One-line summary of failed steps for the timeline.
pub fn failure_detail(r: &RunResult) -> Option<String> {
    let f: Vec<String> = r.steps.iter().filter(|s| !s.ok).map(|s| format!("{}: {}", s.action, s.error.clone().unwrap_or_default())).collect();
    (!f.is_empty()).then(|| f.join("; "))
}

/// Atomically write JSON (tmp + rename).
pub fn save_json<T: Serialize>(path: &std::path::Path, v: &T) -> anyhow::Result<()> {
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(v)?)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

/// Shallow JSON merge used for partial updates (`PUT` with a subset of fields).
pub fn merge(base: &mut Value, patch: &Value) {
    if let (Some(b), Some(p)) = (base.as_object_mut(), patch.as_object()) {
        for (k, v) in p {
            b.insert(k.clone(), v.clone());
        }
    }
}
