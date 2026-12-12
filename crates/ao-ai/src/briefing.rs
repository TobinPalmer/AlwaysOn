//! Periodic AI briefing of the PC, published on hub topic `ai.briefing`.
use ao_core::Ctx;
use chrono::Timelike;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::context::{self, DigestOpts};
use crate::protocol::extract_json;
use crate::Ai;

pub struct BriefingState {
    file: PathBuf,
    latest: Mutex<Option<Value>>,
    running: tokio::sync::Mutex<()>,
    last_morning: Mutex<Option<chrono::NaiveDate>>,
}

impl BriefingState {
    pub fn load(ctx: &Ctx) -> Self {
        let file = ctx.paths().sub("ai").join("briefing.json");
        let latest = std::fs::read_to_string(&file).ok().and_then(|s| serde_json::from_str(&s).ok());
        Self { file, latest: Mutex::new(latest), running: Default::default(), last_morning: Mutex::new(None) }
    }

    pub fn latest(&self) -> Option<Value> {
        self.latest.lock().clone()
    }

    fn age_ms(&self) -> i64 {
        self.latest().and_then(|b| b.get("generated_ms").and_then(Value::as_i64)).map(|t| ao_core::now_ms() - t).unwrap_or(i64::MAX)
    }
}

/// Refresh unless background AI is paused for low quota (scheduled/stale refreshes).
async fn refresh_background(ai: &Arc<Ai>) -> Result<Value, String> {
    let model = ai.background_model().await?;
    refresh_with(ai, model).await
}

/// Explicit refresh (user asked): runs even when background AI is paused.
pub async fn refresh(ai: &Arc<Ai>) -> Result<Value, String> {
    refresh_with(ai, ai.cfg().background_model_at(ao_core::now_ms())).await
}

async fn refresh_with(ai: &Arc<Ai>, model: String) -> Result<Value, String> {
    let Ok(_g) = ai.briefing.running.try_lock() else {
        // another refresh is in flight: wait for it and return its result
        let _g = ai.briefing.running.lock().await;
        return ai.briefing.latest().ok_or_else(|| "briefing failed".into());
    };
    let digest = serde_json::to_string(&context::digest(&ai.ctx, &DigestOpts { timeline: 25, max_chars: 8000, topics: None })).unwrap_or_default();
    let hour = chrono::Local::now().hour();
    let kind = if (5..11).contains(&hour) { "morning" } else { "status" };
    let prompt = format!(
        "Live PC state + recent activity (JSON):\n{digest}\n\nWrite a {kind} briefing about this computer for its owner. Return ONLY JSON: {{\"text\": \"1-2 sentence headline summary\", \"bullets\": [\"3-6 short bullets\"]}}. Cover what is present in the data: health (temps, disk, memory, battery), mining status and earnings, pending updates, weather/calendar, notable events or problems. Skip sections with no data; never invent numbers."
    );
    let r = ai.generate("briefing", model, prompt, None).await?;
    let v = extract_json(&r.text).unwrap_or_else(|| json!({"text": r.text, "bullets": []}));
    let b = json!({
        "text": v.get("text").and_then(Value::as_str).unwrap_or("").trim(),
        "bullets": v.get("bullets").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter_map(|x| x.as_str().map(|s| json!(s.trim()))).collect::<Vec<_>>(),
        "generated_ms": ao_core::now_ms(),
        "model": r.model,
        "kind": kind,
    });
    *ai.briefing.latest.lock() = Some(b.clone());
    let _ = std::fs::write(&ai.briefing.file, b.to_string());
    ai.ctx.hub().publish("ai.briefing", &b);
    Ok(b)
}

/// Trigger a background refresh if stale (used by GET /ai/briefing).
pub fn refresh_if_stale(ai: &Arc<Ai>) {
    let minutes = ai.cfg().briefing_interval_min;
    if minutes == 0 {
        return;
    }
    let interval = minutes.max(5) as i64 * 60_000;
    if ai.ready() && ai.briefing.age_ms() > interval {
        let a = ai.clone();
        tokio::spawn(async move {
            if let Err(e) = refresh_background(&a).await {
                tracing::info!("ai: briefing not refreshed: {e}");
            }
        });
    }
}

pub fn spawn_loop(ai: Arc<Ai>) {
    tokio::spawn(async move {
        // give modules time to publish their first data
        tokio::time::sleep(Duration::from_secs(90)).await;
        loop {
            let cfg = ai.cfg();
            if ai.ready() {
                let now = chrono::Local::now();
                let today = now.date_naive();
                let mut due = false;
                if let Some((h, m)) = crate::config::parse_hhmm(&cfg.briefing_morning) {
                    let passed = (now.hour(), now.minute()) >= (h, m) && now.hour() < h + 4;
                    let mut last = ai.briefing.last_morning.lock();
                    if passed && *last != Some(today) {
                        *last = Some(today);
                        due = true;
                    }
                }
                if cfg.briefing_interval_min > 0
                    && ai.ctx.hub().receiver_count() > 0
                    && ai.briefing.age_ms() >= cfg.briefing_interval_min as i64 * 60_000
                {
                    due = true;
                }
                if due {
                    match refresh_background(&ai).await {
                        Ok(_) => tracing::info!("ai: briefing refreshed"),
                        Err(e) => tracing::warn!("ai: briefing failed: {e}"),
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}
