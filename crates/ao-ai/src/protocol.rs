//! Action protocol: the model replies with text plus an optional fenced ```actions JSON block;
//! we parse it into validated proposals that the user confirms (or, for explicit commands,
//! auto-run when not dangerous).
use ao_core::{ApiError, Ctx};
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Debug, Clone)]
pub struct Proposed {
    pub action: String,
    pub args: Value,
    pub reason: String,
    /// Expected effect the model predicts ("~5°C cooler · −6% hashrate").
    pub effect: Option<String>,
    /// Measurable outcome the user should notice afterwards ("about 5 °C cooler in a few minutes").
    pub expect: Option<String>,
}

impl Proposed {
    pub fn new(action: impl Into<String>, args: Value, reason: impl Into<String>) -> Self {
        Self { action: action.into(), args, reason: reason.into(), effect: None, expect: None }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Proposal {
    pub proposal_id: String,
    pub action: String,
    pub title: String,
    pub args: Value,
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effect: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expect: Option<String>,
    pub dangerous: bool,
    /// `proposed | executed | failed | rejected`
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub source: String,
    pub created_ms: i64,
}

/// Find a JSON value in free text: whole text, fenced block, or first balanced {...}/[...].
pub fn extract_json(text: &str) -> Option<Value> {
    let t = text.trim();
    if let Ok(v) = serde_json::from_str::<Value>(t) {
        return Some(v);
    }
    for (_, body, _, _) in fences(t) {
        if let Ok(v) = serde_json::from_str::<Value>(body.trim()) {
            return Some(v);
        }
    }
    for open in ['{', '['] {
        if let Some(start) = t.find(open) {
            if let Some(v) = balanced(&t[start..]) {
                return Some(v);
            }
        }
    }
    None
}

/// Parse the first balanced JSON value at the start of `s` (string-aware).
fn balanced(s: &str) -> Option<Value> {
    let mut depth = 0i32;
    let mut in_str = false;
    let mut esc = false;
    for (i, c) in s.char_indices() {
        if in_str {
            match (esc, c) {
                (true, _) => esc = false,
                (false, '\\') => esc = true,
                (false, '"') => in_str = false,
                _ => {}
            }
            continue;
        }
        match c {
            '"' => in_str = true,
            '{' | '[' => depth += 1,
            '}' | ']' => {
                depth -= 1;
                if depth == 0 {
                    return serde_json::from_str(&s[..=i]).ok();
                }
            }
            _ => {}
        }
    }
    None
}

/// Fenced code blocks: (lang, body, start byte, end byte). An unterminated last block runs to
/// the end of the text.
pub(crate) fn fences(text: &str) -> Vec<(String, &str, usize, usize)> {
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(i) = text[pos..].find("```") {
        let start = pos + i;
        let after = start + 3;
        let line_end = text[after..].find('\n').map(|n| after + n).unwrap_or(text.len());
        let lang = text[after..line_end].trim().to_lowercase();
        let body_start = (line_end + 1).min(text.len());
        match text[body_start..].find("```") {
            Some(j) => {
                let body_end = body_start + j;
                out.push((lang, &text[body_start..body_end], start, body_end + 3));
                pos = body_end + 3;
            }
            None => {
                out.push((lang, &text[body_start..], start, text.len()));
                break;
            }
        }
    }
    out
}

fn to_proposed(v: &Value) -> Vec<Proposed> {
    let arr = match v {
        Value::Array(a) => a.clone(),
        Value::Object(o) if o.contains_key("actions") => o["actions"].as_array().cloned().unwrap_or_default(),
        Value::Object(o) if o.contains_key("action") => vec![v.clone()],
        _ => return vec![],
    };
    arr.iter()
        .filter_map(|x| {
            let action = x.get("action").or(x.get("id")).and_then(Value::as_str)?.trim().to_string();
            let mut args = x.get("args").cloned().unwrap_or(json!({}));
            if let Value::String(s) = &args {
                args = serde_json::from_str(s).unwrap_or(json!({}));
            }
            if args.is_null() {
                args = json!({});
            }
            let reason = x.get("reason").and_then(Value::as_str).unwrap_or("").to_string();
            let short = |k: &str| x.get(k).and_then(Value::as_str).map(|s| s.trim().chars().take(120).collect::<String>()).filter(|s| !s.is_empty());
            let (effect, expect) = (short("effect"), short("expect"));
            Some(Proposed { action, args, reason, effect, expect })
        })
        .collect()
}

/// Split model output into display text and proposed actions.
pub fn split_actions(text: &str) -> (String, Vec<Proposed>) {
    let mut clean = String::new();
    let mut last = 0;
    let mut found = Vec::new();
    for (lang, body, start, end) in fences(text) {
        if !matches!(lang.as_str(), "actions" | "action" | "json" | "") {
            continue;
        }
        let parsed = serde_json::from_str::<Value>(body.trim()).ok().or_else(|| balanced(body.trim_start()));
        let Some(v) = parsed else {
            if lang == "actions" {
                // malformed actions block: hide it anyway
                clean.push_str(&text[last..start]);
                last = end;
            }
            continue;
        };
        let p = to_proposed(&v);
        if p.is_empty() && lang != "actions" {
            continue;
        }
        found.extend(p);
        clean.push_str(&text[last..start]);
        last = end;
    }
    clean.push_str(&text[last..]);
    (clean.trim().to_string(), found)
}

/// A normalized `{x,y,w,h}` rect: every value in 0..1, non-empty, inside the unit square.
fn unit_rect(b: &Value) -> Option<Value> {
    let g = |k: &str| b.get(k).and_then(Value::as_f64).filter(|v| (0.0..=1.0).contains(v));
    let (x, y, w, h) = (g("x")?, g("y")?, g("w")?, g("h")?);
    (w > 0.0 && h > 0.0 && x + w <= 1.001 && y + h <= 1.001).then(|| json!({ "x": x, "y": y, "w": w, "h": h }))
}

/// Does the rect contain the point (with a little slack for rounding / model imprecision)?
fn rect_contains(b: &Value, px: f64, py: f64) -> bool {
    const E: f64 = 0.01;
    let g = |k: &str| b.get(k).and_then(Value::as_f64).unwrap_or(f64::NAN);
    px >= g("x") - E && px <= g("x") + g("w") + E && py >= g("y") - E && py <= g("y") + g("h") + E
}

/// The model's `bounds` for a click at `(x, y)`, if sane.
fn model_bounds(args: &Value, x: f64, y: f64) -> Option<Value> {
    args.get("bounds").and_then(unit_rect).filter(|b| rect_contains(b, x, y))
}

/// Give `input.click` proposals a `bounds {x,y,w,h}` (0..1 of the monitor) so the UI can
/// outline the control about to be clicked: the OS UI-automation rect of the element under the
/// point (`input.element_at`) when available, else the model's own `bounds` if sane, else none.
pub async fn add_click_bounds(ctx: &Ctx, items: &mut [Proposed]) {
    let lookup = ctx.actions().spec("input.element_at").is_some();
    for p in items.iter_mut().filter(|p| p.action == "input.click").take(8) {
        let unit = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|v| (0.0..=1.0).contains(v));
        let (Some(x), Some(y)) = (unit(p.args.get("x")), unit(p.args.get("y"))) else { continue };
        let mut found = None;
        if lookup {
            let q = json!({ "x": x, "y": y, "monitor": p.args.get("monitor").cloned().unwrap_or(json!(0)) });
            let run = ctx.actions().run(ctx.clone(), "input.element_at", q);
            if let Ok(Ok(r)) = tokio::time::timeout(std::time::Duration::from_secs(3), run).await {
                found = r.get("bounds").and_then(unit_rect).filter(|b| rect_contains(b, x, y));
            }
        }
        let bounds = found.or_else(|| model_bounds(&p.args, x, y));
        if let Some(o) = p.args.as_object_mut() {
            match bounds {
                Some(b) => o.insert("bounds".into(), b),
                None => o.remove("bounds"),
            };
        }
    }
}

/// Streams deltas through while hiding a trailing ```actions / ```meta block.
#[derive(Default)]
pub struct DeltaFilter {
    hold: String,
    suppressed: bool,
}

const MARKERS: [&str; 3] = ["```actions", "```meta", "```curves"];

impl DeltaFilter {
    pub fn push(&mut self, d: &str) -> String {
        if self.suppressed {
            return String::new();
        }
        self.hold.push_str(d);
        if let Some(i) = MARKERS.iter().filter_map(|m| self.hold.find(m)).min() {
            self.suppressed = true;
            let out = self.hold[..i].to_string();
            self.hold.clear();
            return out;
        }
        // keep a suffix that could be the start of a marker
        let mut keep = 0;
        for m in MARKERS {
            for k in (1..m.len()).rev() {
                if k > keep && self.hold.ends_with(&m[..k]) {
                    keep = k;
                    break;
                }
            }
        }
        let cut = self.hold.len() - keep;
        let out = self.hold[..cut].to_string();
        self.hold.drain(..cut);
        out
    }

    pub fn finish(&mut self) -> String {
        if self.suppressed {
            String::new()
        } else {
            std::mem::take(&mut self.hold)
        }
    }
}

/// In-memory proposal store (1 h TTL).
#[derive(Default)]
pub struct Proposals {
    map: Mutex<HashMap<String, Proposal>>,
}

impl Proposals {
    /// Validate against the registry and store. Unknown actions are dropped (logged).
    pub fn create(&self, ctx: &Ctx, source: &str, items: Vec<Proposed>) -> Vec<Proposal> {
        let now = ao_core::now_ms();
        let mut out = Vec::new();
        for p in items {
            if p.action.starts_with("ai.") {
                continue;
            }
            let Some(spec) = ctx.actions().spec(&p.action) else {
                tracing::info!("ai: model proposed unknown action {}", p.action);
                continue;
            };
            let args = if p.args.is_object() { p.args } else { json!({}) };
            out.push(Proposal {
                proposal_id: uuid::Uuid::new_v4().to_string(),
                action: spec.id,
                title: spec.title,
                args,
                reason: p.reason,
                effect: p.effect,
                expect: p.expect,
                dangerous: spec.dangerous,
                status: "proposed".into(),
                result: None,
                error: None,
                source: source.into(),
                created_ms: now,
            });
        }
        let mut m = self.map.lock();
        m.retain(|_, v| now - v.created_ms < 3_600_000);
        for p in &out {
            m.insert(p.proposal_id.clone(), p.clone());
        }
        out
    }

    pub fn get(&self, id: &str) -> Option<Proposal> {
        self.map.lock().get(id).cloned()
    }

    fn update(&self, p: &Proposal) {
        self.map.lock().insert(p.proposal_id.clone(), p.clone());
    }

    pub fn recent(&self) -> Vec<Proposal> {
        let mut v: Vec<Proposal> = self.map.lock().values().cloned().collect();
        v.sort_by_key(|p| std::cmp::Reverse(p.created_ms));
        v
    }

    /// Execute a proposal (user confirmed, or auto-run for explicit commands).
    pub async fn execute(&self, ctx: &Ctx, id: &str) -> Result<Proposal, ApiError> {
        let mut p = self.get(id).ok_or_else(|| ApiError::NotFound(format!("proposal {id}")))?;
        if p.status != "proposed" {
            return Err(ApiError::Conflict(format!("proposal already {}", p.status)));
        }
        p.status = "running".into();
        self.update(&p);
        let before = crate::hints::Before::from_topics(|t| ctx.hub().latest(t).map(|v| (*v).clone()));
        match ctx.actions().run(ctx.clone(), &p.action, p.args.clone()).await {
            Ok(r) => {
                p.status = "executed".into();
                let delta = crate::hints::derive_delta(&p.action, &p.args, &before);
                let job = crate::hints::derive_job(&p.action, &p.args, &r, &before);
                p.result = Some(crate::hints::annotate_result(r, delta, job));
                ctx.timeline().push("ai", ao_core::timeline::Level::Info, format!("AI action: {}", p.title), (!p.reason.is_empty()).then(|| p.reason.clone()));
            }
            Err(e) => {
                p.status = "failed".into();
                p.error = Some(e.to_string());
                ctx.timeline().warn("ai", format!("AI action failed: {} ({e})", p.title));
            }
        }
        self.update(&p);
        Ok(p)
    }

    pub fn reject(&self, id: &str) -> Result<Proposal, ApiError> {
        let mut p = self.get(id).ok_or_else(|| ApiError::NotFound(format!("proposal {id}")))?;
        if p.status == "proposed" {
            p.status = "rejected".into();
            self.update(&p);
        }
        Ok(p)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn click_bounds_validation() {
        let a = json!({ "x": 0.5, "y": 0.5, "bounds": { "x": 0.45, "y": 0.48, "w": 0.1, "h": 0.04 } });
        assert_eq!(model_bounds(&a, 0.5, 0.5), Some(json!({ "x": 0.45, "y": 0.48, "w": 0.1, "h": 0.04 })));
        // point outside the rect
        assert_eq!(model_bounds(&a, 0.9, 0.9), None);
        // pixels instead of fractions, empty, out of the unit square, missing
        assert_eq!(model_bounds(&json!({ "bounds": { "x": 640, "y": 480, "w": 80, "h": 30 } }), 0.5, 0.5), None);
        assert_eq!(model_bounds(&json!({ "bounds": { "x": 0.4, "y": 0.4, "w": 0, "h": 0.1 } }), 0.4, 0.4), None);
        assert_eq!(model_bounds(&json!({ "bounds": { "x": 0.9, "y": 0.4, "w": 0.5, "h": 0.1 } }), 0.95, 0.45), None);
        assert_eq!(model_bounds(&json!({}), 0.5, 0.5), None);
        // extra keys are dropped
        let b = unit_rect(&json!({ "x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2, "label": "x" })).unwrap();
        assert_eq!(b.as_object().unwrap().len(), 4);
    }
    #[test]
    fn split() {
        let t = "Sure.\n\n```actions\n[{\"action\":\"perf.set_mode\",\"args\":{\"mode\":\"silent\"},\"reason\":\"quiet\",\"effect\":\"~5°C cooler\",\"expect\":\"about 5 °C cooler in a few minutes\"}]\n```\n";
        let (c, a) = split_actions(t);
        assert_eq!(c, "Sure.");
        assert_eq!(a.len(), 1);
        assert_eq!(a[0].args["mode"], "silent");
        assert_eq!(a[0].effect.as_deref(), Some("~5°C cooler"));
        assert_eq!(a[0].expect.as_deref(), Some("about 5 °C cooler in a few minutes"));
        // unterminated + json lang + code blocks preserved
        let t = "Run `x`:\n```bash\nls\n```\n```json\n{\"actions\":[{\"action\":\"miner.stop\"}]}";
        let (c, a) = split_actions(t);
        assert!(c.contains("```bash"));
        assert_eq!(a[0].action, "miner.stop");
    }

    #[test]
    fn filter() {
        let mut f = DeltaFilter::default();
        let mut out = String::new();
        for d in ["Hello ", "wor", "ld\n`", "``act", "ions\n[{}]", "\n```"] {
            out.push_str(&f.push(d));
        }
        out.push_str(&f.finish());
        assert_eq!(out, "Hello world\n");
        let mut f = DeltaFilter::default();
        let s = f.push("a ``") + &f.push("` code") + &f.finish();
        assert_eq!(s, "a ``` code");
        let mut f = DeltaFilter::default();
        let s = f.push("Done.\n```me") + &f.push("ta\nfollowup: x\n```") + &f.finish();
        assert_eq!(s, "Done.\n");
        let mut f = DeltaFilter::default();
        let s = f.push("see ```m") + &f.push("ermaid\n```") + &f.finish();
        assert_eq!(s, "see ```mermaid\n```");
    }

    #[test]
    fn json_extract() {
        assert_eq!(extract_json("here: {\"a\": [1, \"}\"]} trailing").unwrap()["a"][1], "}");
        assert!(extract_json("```json\n{\"x\":1}\n```").is_some());
    }
}
