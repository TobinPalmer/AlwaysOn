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
    /// Shortcuts: argument names asked for each time it runs (`POST /shortcuts/{id}/run {inputs}`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ask: Vec<String>,
}

pub fn empty_obj() -> Value {
    json!({})
}

pub fn step(action: &str, args: Value) -> Step {
    Step { action: action.into(), args, delay_s: None, continue_on_error: false, ask: vec![] }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepResult {
    pub action: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// How long the step took (excluding its `delay_s`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunResult {
    pub ok: bool,
    pub ts: i64,
    pub duration_ms: i64,
    /// What started the run (`manual`, `schedule 01:00`, `system.gpu.0.temp_c = 87 > 85`…).
    pub reason: String,
    pub steps: Vec<StepResult>,
    /// Plain-English sentence describing the failure (failed runs only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// Metric that fired the run: `{path, value, threshold, held_s}` (metric triggers only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trigger_context: Option<Value>,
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
/// Fill run-time answers into steps: `inputs` = `{"<step index>": {arg: value}}`. Only arguments
/// the step marks `ask` may be given.
pub fn apply_inputs(steps: &[Step], inputs: &Value) -> Result<Vec<Step>, String> {
    let mut out = steps.to_vec();
    let Some(m) = inputs.as_object() else {
        return if inputs.is_null() { Ok(out) } else { Err("inputs must be an object keyed by step index".into()) };
    };
    for (k, v) in m {
        let i: usize = k.parse().map_err(|_| format!("inputs key {k} isn't a step index"))?;
        let st = out.get_mut(i).ok_or_else(|| format!("there is no step {}", i + 1))?;
        let args = v.as_object().ok_or_else(|| format!("inputs for step {} must be an object", i + 1))?;
        for (a, val) in args {
            if !st.ask.iter().any(|x| x == a) {
                return Err(format!("step {} ({}) doesn't ask for {a}", i + 1, st.action));
            }
            if !st.args.is_object() {
                st.args = json!({});
            }
            st.args[a.as_str()] = val.clone();
        }
    }
    Ok(out)
}

pub async fn run_steps(ctx: &Ctx, steps: &[Step], allow_dangerous: bool, reason: &str, forbid: &[&str]) -> RunResult {
    let t0 = now_ms();
    let mut out = Vec::with_capacity(steps.len());
    let mut ok = true;
    for s in steps {
        if let Some(d) = s.delay_s.filter(|d| *d > 0.0) {
            tokio::time::sleep(Duration::from_secs_f64(d.min(3600.0))).await;
        }
        let t1 = now_ms();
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
            Ok(v) => StepResult { action: s.action.clone(), ok: true, result: Some(v), error: None, ms: Some(now_ms() - t1) },
            Err(e) => StepResult { action: s.action.clone(), ok: false, result: None, error: Some(e), ms: Some(now_ms() - t1) },
        });
        if !step_ok {
            ok = false;
            if !s.continue_on_error {
                break;
            }
        }
    }
    let summary = failure_summary(ctx, steps.len(), &out);
    RunResult { ok, ts: t0, duration_ms: now_ms() - t0, reason: reason.to_string(), steps: out, summary, trigger_context: None }
}

/// "Step 2 of 3 (Set performance mode) failed: …" for the first failed step.
fn failure_summary(ctx: &Ctx, total: usize, out: &[StepResult]) -> Option<String> {
    let (i, s) = out.iter().enumerate().find(|(_, s)| !s.ok)?;
    let title = ctx.actions().spec(&s.action).map(|sp| sp.title.clone());
    Some(summary_sentence(i, total, &s.action, title.as_deref(), s.error.as_deref().unwrap_or("")))
}

pub fn summary_sentence(i: usize, total: usize, action: &str, title: Option<&str>, error: &str) -> String {
    let what = title.filter(|t| !t.is_empty()).unwrap_or(action);
    let err = error.trim().trim_end_matches('.');
    let pos = if total > 1 { format!("Step {} of {total}", i + 1) } else { "The only step".into() };
    if err.is_empty() {
        format!("{pos} ({what}) failed.")
    } else {
        format!("{pos} ({what}) failed: {err}.")
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summaries() {
        assert_eq!(summary_sentence(1, 3, "perf.set_mode", Some("Set the performance mode"), "Armoury Crate service not responding."), "Step 2 of 3 (Set the performance mode) failed: Armoury Crate service not responding.");
        assert_eq!(summary_sentence(0, 1, "x.y", None, ""), "The only step (x.y) failed.");
    }

    #[test]
    fn inputs_fill_ask_args() {
        let mut a = step("power.keep_awake", json!({"enabled": true, "minutes": 60}));
        a.ask = vec!["minutes".into()];
        let steps = vec![step("media.pause", json!({})), a];
        let r = apply_inputs(&steps, &json!({"1": {"minutes": 90}})).unwrap();
        assert_eq!(r[1].args, json!({"enabled": true, "minutes": 90}));
        assert_eq!(r[0].args, json!({}));
        assert!(apply_inputs(&steps, &json!({"0": {"x": 1}})).unwrap_err().contains("doesn't ask"));
        assert!(apply_inputs(&steps, &json!({"5": {}})).is_err());
        assert!(apply_inputs(&steps, &Value::Null).is_ok());
        assert!(serde_json::to_value(&steps[0]).unwrap().get("ask").is_none());
    }
}
