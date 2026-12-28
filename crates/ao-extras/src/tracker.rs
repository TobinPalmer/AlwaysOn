//! BoilerTracker assignment reminders.
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use chrono::{DateTime, Local, NaiveDate, TimeZone};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

const API_URL: &str = "https://tracker-api.boiler.tools";
const POLL_MIN: u64 = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TrackerConfig {
    pub enabled: bool,
    pub api_url: String,
    pub token: String,
    pub lead_hours: f64,
}

impl Default for TrackerConfig {
    fn default() -> Self {
        Self {
            enabled: std::env::var("ALWAYSON_TRACKER_TOKEN").is_ok(),
            api_url: API_URL.into(),
            token: std::env::var("ALWAYSON_TRACKER_TOKEN").unwrap_or_default(),
            lead_hours: 2.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct ReminderState {
    sent: HashSet<String>,
}

static STATE: OnceLock<Arc<Mutex<ReminderState>>> = OnceLock::new();

fn state(ctx: &Ctx) -> Arc<Mutex<ReminderState>> {
    STATE
        .get_or_init(|| {
            let file = ctx.paths().sub("extras").join("tracker_reminders.json");
            let state = std::fs::read_to_string(file)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            Arc::new(Mutex::new(state))
        })
        .clone()
}

fn state_file(ctx: &Ctx) -> PathBuf {
    ctx.paths().sub("extras").join("tracker_reminders.json")
}

fn save_state(ctx: &Ctx, state: &ReminderState) {
    let path = state_file(ctx);
    let tmp = path.with_extension("json.tmp");
    if let Ok(text) = serde_json::to_string_pretty(state) {
        let _ = std::fs::write(&tmp, text).and_then(|_| std::fs::rename(tmp, path));
    }
}

fn masked(c: &TrackerConfig) -> Value {
    json!({
        "enabled": c.enabled,
        "configured": !c.token.trim().is_empty(),
        "api_url": c.api_url,
        "lead_hours": c.lead_hours.clamp(0.25, 72.0),
    })
}

#[derive(Debug, Deserialize)]
struct SettingsBody {
    enabled: Option<bool>,
    api_url: Option<String>,
    token: Option<String>,
    lead_hours: Option<f64>,
}

async fn h_settings(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(masked(&ctx.module_config::<TrackerConfig>("tracker"))))
}

async fn h_settings_put(
    State(ctx): State<Ctx>,
    Json(body): Json<SettingsBody>,
) -> ApiResult<Json<Value>> {
    let mut c = ctx.module_config::<TrackerConfig>("tracker");
    if let Some(v) = body.enabled {
        c.enabled = v;
    }
    if let Some(v) = body.api_url {
        let v = v.trim().trim_end_matches('/').to_string();
        if v.is_empty() {
            c.api_url = API_URL.into();
        } else {
            c.api_url = v;
        }
    }
    if let Some(v) = body.token {
        c.token = v.trim().to_string();
    }
    if let Some(v) = body.lead_hours {
        if !v.is_finite() || !(0.25..=72.0).contains(&v) {
            return Err(ApiError::bad("lead_hours must be between 0.25 and 72"));
        }
        c.lead_hours = v;
    }
    ctx.save_module_config("tracker", &c)
        .map_err(|e| ApiError::internal(format!("Could not save BoilerTracker settings: {e}")))?;
    if c.enabled && c.token.trim().is_empty() {
        return Err(ApiError::bad(
            "A BoilerTracker API token is required when reminders are enabled",
        ));
    }
    Ok(Json(masked(&c)))
}

fn first_array(v: &Value) -> &[Value] {
    v.as_array()
        .or_else(|| v.get("assignments").and_then(Value::as_array))
        .map_or(&[], |items| items.as_slice())
}

fn done(a: &Value) -> bool {
    a["completed"]
        .as_bool()
        .or_else(|| a["plan"]["done"].as_bool())
        .unwrap_or(false)
}

fn title(a: &Value) -> String {
    a["title"]
        .as_str()
        .or_else(|| a["name"].as_str())
        .unwrap_or("Assignment")
        .to_string()
}

fn assignment_id(a: &Value) -> String {
    a["id"]
        .as_str()
        .or_else(|| a["assignmentId"].as_str())
        .unwrap_or(&title(a))
        .to_string()
}

fn due_ms(a: &Value) -> Option<i64> {
    let deadlines = a["deadlines"].as_array()?;
    deadlines
        .iter()
        .filter(|d| d["kind"].as_str().is_none_or(|k| k == "due"))
        .filter_map(|d| {
            let date = &d["date"];
            let raw = date["value"].as_str().or_else(|| date.as_str())?;
            if let Ok(v) = DateTime::parse_from_rfc3339(raw) {
                return Some(v.timestamp_millis());
            }
            let d = NaiveDate::parse_from_str(raw, "%Y-%m-%d").ok()?;
            Some(
                Local
                    .from_local_datetime(&d.and_hms_opt(23, 59, 59)?)
                    .single()?
                    .timestamp_millis(),
            )
        })
        .min()
}

fn course(a: &Value) -> String {
    a["course"]["code"]
        .as_str()
        .or_else(|| a["course"]["name"].as_str())
        .unwrap_or("")
        .to_string()
}

async fn fetch(ctx: &Ctx, c: &TrackerConfig) -> anyhow::Result<Vec<Value>> {
    let response = ctx
        .http()
        .get(format!(
            "{}/api/v1/assignments",
            c.api_url.trim_end_matches('/')
        ))
        .bearer_auth(c.token.trim())
        .timeout(Duration::from_secs(20))
        .send()
        .await?;
    let status = response.status();
    if !status.is_success() {
        return Err(anyhow::anyhow!("BoilerTracker returned {status}"));
    }
    Ok(first_array(&response.json::<Value>().await?).to_vec())
}

async fn poll_once(ctx: &Ctx) -> anyhow::Result<usize> {
    let c = ctx.module_config::<TrackerConfig>("tracker");
    if !c.enabled || c.token.trim().is_empty() {
        return Ok(0);
    }
    let assignments = fetch(ctx, &c).await?;
    let now = now_ms();
    let lead = (c.lead_hours.clamp(0.25, 72.0) * 3_600_000.0) as i64;
    let state = state(ctx);
    let mut s = state.lock();
    s.sent.retain(|key| {
        assignments
            .iter()
            .any(|a| format!("{}:{}", assignment_id(a), due_ms(a).unwrap_or_default()) == *key)
    });
    let mut count = 0;
    for a in assignments.iter().filter(|a| !done(a)) {
        let Some(due) = due_ms(a) else { continue };
        if due <= now || now < due - lead {
            continue;
        }
        let key = format!("{}:{due}", assignment_id(a));
        if !s.sent.insert(key) {
            continue;
        }
        let name = title(a);
        let course = course(a);
        let detail = if course.is_empty() {
            format!("{name} is due in about {}.", format_duration(due - now))
        } else {
            format!(
                "{course}: {name} is due in about {}.",
                format_duration(due - now)
            )
        };
        let subject = format!("Assignment due soon: {name}");
        ctx.notify_desktop(&subject, &detail);
        ctx.hub().emit(
            "alert",
            json!({"level":"warning", "title":subject, "body":detail, "source":"boilertracker"}),
        );
        ctx.timeline().warn("boilertracker", detail);
        count += 1;
    }
    save_state(ctx, &s);
    Ok(count)
}

fn format_duration(ms: i64) -> String {
    let minutes = (ms.max(0) / 60_000).max(1);
    if minutes >= 120 {
        format!("{} hours", (minutes as f64 / 60.0).round() as i64)
    } else {
        format!("{} minutes", minutes)
    }
}

async fn h_test(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let c = ctx.module_config::<TrackerConfig>("tracker");
    if c.token.trim().is_empty() {
        return Err(ApiError::bad("Configure a BoilerTracker API token first"));
    }
    let assignments = fetch(&ctx, &c)
        .await
        .map_err(|e| ApiError::bad(format!("BoilerTracker test failed: {e}")))?;
    let body = format!(
        "BoilerTracker is connected. Found {} assignment{}.",
        assignments.len(),
        if assignments.len() == 1 { "" } else { "s" }
    );
    ctx.notify_desktop("BoilerTracker connected", &body);
    ctx.hub().emit("alert", json!({"level":"info", "title":"BoilerTracker connected", "body":body, "source":"boilertracker"}));
    Ok(Json(json!({"ok": true, "assignments": assignments.len()})))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/tracker/settings", get(h_settings).put(h_settings_put))
        .route("/tracker/test", post(h_test))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("tracker_reminders", true);
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(POLL_MIN * 60));
        tick.tick().await;
        loop {
            tick.tick().await;
            if let Err(e) = poll_once(&ctx).await {
                tracing::warn!("BoilerTracker reminder poll failed: {e}");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn extracts_due_and_completion() {
        let a = json!({"id":"a","title":"Lab","plan":{"done":false},"deadlines":[{"kind":"due","date":{"kind":"instant","value":"2027-01-01T12:00:00Z"}}]});
        assert!(!done(&a));
        assert!(due_ms(&a).is_some());
        assert_eq!(title(&a), "Lab");
    }
}
