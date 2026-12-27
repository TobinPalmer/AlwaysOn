//! HTTP routes of the AI module. See docs/API.md "AI (`ao-ai`)".
use ao_core::{ApiError, ApiResult, ModRouter};
use axum::extract::{Path, Query};
use axum::http::{header, HeaderMap};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

use crate::config::SettingsPatch;
use crate::features::{self, AskReq, AutomationReq, ChatReq, CommandReq, FanReq, LogReq, ProcessReq, SummarizeReq, VisionReq};
use crate::{anomalies, briefing, get_ai, prompts, sse};

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/ai/status", get(h_status))
        .route("/ai/models", get(h_models))
        .route("/ai/settings", get(h_settings).put(h_put_settings))
        .route("/ai/warm", post(h_warm))
        .route("/ai/chat", post(h_chat))
        .route("/ai/threads", get(h_threads))
        .route("/ai/threads/{id}", get(h_thread).patch(h_patch_thread).delete(h_delete_thread))
        .route("/ai/threads/{id}/fork", post(h_fork_thread))
        .route("/ai/threads/{id}/title", post(h_title_thread))
        .route("/ai/memory", get(h_memory).put(h_put_memory))
        .route("/ai/usage/history", get(h_usage_history))
        .route("/ai/usage/reset", post(h_usage_reset))
        .route("/ai/shortcut", post(h_shortcut))
        .route("/ai/command", post(h_command))
        .route("/ai/ask", post(h_ask))
        .route("/ai/briefing", get(h_briefing))
        .route("/ai/briefing/refresh", post(h_briefing_refresh))
        .route("/ai/vision", post(h_vision))
        .route("/ai/fan-curve", post(h_fan_curve))
        .route("/ai/automation", post(h_automation))
        .route("/ai/anomalies", get(h_anomalies).post(h_anomalies_check))
        .route("/ai/summarize-timeline", post(h_summarize))
        .route("/ai/process-insight", post(h_process))
        .route("/ai/log-doctor", post(h_log))
        .route("/ai/explain-event", post(h_explain_event))
        .route("/ai/proposals", get(h_proposals))
        .route("/ai/actions/confirm", post(h_confirm))
        .route("/ai/actions/reject", post(h_reject))
        .route("/ai/cancel", post(h_cancel))
}

// ------------------------------------------------------------------ status / settings

#[derive(Deserialize, Default)]
struct StatusQ {
    #[serde(default)]
    quota: Option<u8>,
    /// `0` = don't mark the default models as in use (no pre-warm).
    #[serde(default)]
    warm: Option<u8>,
}

async fn h_status(Query(q): Query<StatusQ>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    let cfg = ai.cfg();
    let ready = ai.ready();
    // Opening an AI surface → keep the default models warm (lazy pre-warm).
    let agy_available = cfg.enabled && ai.agy.path().is_some();
    if agy_available && q.warm != Some(0) {
        ai.runner.touch(&cfg.fast_model, None);
        ai.runner.touch(&cfg.chat_model, None);
        *ai.last_request.lock() = Some(std::time::Instant::now());
    }
    let quota = if agy_available && q.quota == Some(1) {
        tokio::time::timeout(Duration::from_secs(10), ai.agy.quota(&cfg, true)).await.ok().and_then(Result::ok)
    } else {
        ai.agy.refresh_quota(cfg.clone());
        ai.agy.cached_quota()
    };
    let st = ai.runner.status();
    let bg_model = cfg.background_model_at(ao_core::now_ms());
    Ok(Json(json!({
        "ready": ready,
        "enabled": cfg.enabled,
        "agy_path": ai.agy.path(),
        "defaults": {
            "chat": cfg.chat_model,
            "fast": cfg.fast_model,
            "vision": cfg.vision_model(),
            "features": {
                "chat": cfg.chat_model, "ask": cfg.chat_model, "log_doctor": cfg.chat_model,
                "process_insight": cfg.chat_model, "summarize_timeline": cfg.fast_model,
                "automation": cfg.chat_model, "fan_curve": cfg.chat_model,
                "vision": cfg.vision_model(),
                "command": cfg.fast_model, "briefing": bg_model, "anomalies": bg_model,
                "action_ai_ask": cfg.fast_model, "title": cfg.fast_model,
                "explain_event": cfg.chat_model,
            }
        },
        "effort": cfg.effort,
        "warm_sessions": ai.runner.warm_count(),
        "runner": st,
        "quota": quota,
        "briefing_generated_ms": ai.briefing.latest().and_then(|b| b.get("generated_ms").cloned()),
        "anomalies_enabled": cfg.anomalies_enabled,
        "background_model": bg_model,
        "background_paused": ai.background_paused(),
        "uptime_s": ai.started.elapsed().as_secs(),
    })))
}

#[derive(Deserialize, Default)]
struct ModelsQ {
    #[serde(default)]
    refresh: Option<u8>,
}

async fn h_models(Query(q): Query<ModelsQ>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    ai.require()?;
    let cfg = ai.cfg();
    let mut models: Vec<Value> = if ai.agy.path().is_none() {
        vec![]
    } else {
        match ai.agy.models(&cfg, q.refresh == Some(1)).await {
            Ok(models) => models.into_iter().filter_map(|m| serde_json::to_value(m).ok()).collect(),
            Err(_) if ai.runner.openai.configured() || ai.runner.purdue.configured() => ai.agy.cached_models().unwrap_or_default().into_iter().filter_map(|m| serde_json::to_value(m).ok()).collect(),
            Err(e) => return Err(ApiError::internal(e)),
        }
    };
    if ai.runner.purdue.configured() {
        models.push(json!({"id": "purdue:qwen3.8:27b", "name": crate::purdue::MODEL_LABEL, "family": "other", "effort": null, "quota_remaining": null, "provider": "purdue"}));
    }
    if ai.runner.openai.configured() {
        for (id, name) in crate::openai::MODELS {
            models.push(json!({"id": format!("openai:{id}"), "name": name, "family": "other", "effort": null, "quota_remaining": null, "provider": "openai"}));
        }
    }
    Ok(Json(json!({
        "models": models,
        "defaults": {"chat": cfg.chat_model, "fast": cfg.fast_model, "vision": cfg.vision_model()},
        "effort": cfg.effort,
    })))
}

async fn h_settings() -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    settings_response(&ai, &ai.cfg())
}

fn settings_response(ai: &crate::Ai, cfg: &crate::config::AiConfig) -> ApiResult<Json<Value>> {
    let mut settings = serde_json::to_value(cfg)?;
    settings["purdue_backup_configured"] = json!(ai.runner.purdue.configured());
    settings["purdue_backup_model"] = json!(crate::purdue::MODEL);
    settings["purdue_backup_reason"] = json!(
        if ai.runner.backup_available(cfg) { ai.runner.primary_unavailable(&cfg.chat_model) } else { None }
    );
    settings["openai_configured"] = json!(ai.runner.openai.configured());
    Ok(Json(settings))
}

async fn h_put_settings(Json(patch): Json<SettingsPatch>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    if patch.purdue_backup_enabled == Some(true) && !ai.runner.purdue.configured() {
        return Err(ApiError::bad("Add the Purdue API key to ai/purdue.key in the agent data directory first"));
    }
    let (before, after) = {
        let mut c = ai.cfg.write();
        let mut next = c.clone();
        patch.apply(&mut next).map_err(ApiError::bad)?;
        ai.ctx.save_module_config("ai", &next).map_err(|e| ApiError::internal(format!("Could not save AI settings: {e}")))?;
        let before = std::mem::replace(&mut *c, next);
        (before, c.clone())
    };
    if before.effort != after.effort || before.agy_path != after.agy_path {
        // process flags changed → restart every session
        ai.runner.flush();
    }
    if before.agy_path != after.agy_path {
        ai.agy.detect(&after).await;
    }
    ai.agy.refresh_quota(after.clone());
    ai.ctx.set_cap("ai", ai.ready());
    ai.ctx.timeline().info("ai", "AI settings updated");
    settings_response(&ai, &after)
}

#[derive(Deserialize, Default)]
struct WarmReq {
    model: Option<String>,
}

/// Explicitly pre-warm a model (e.g. when the chat screen opens).
async fn h_warm(body: Option<Json<WarmReq>>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    ai.require()?;
    let cfg = ai.cfg();
    let model = body.and_then(|b| b.0.model).unwrap_or(cfg.chat_model);
    ai.runner.touch(&model, None);
    let r = ai.runner.clone();
    tokio::spawn(async move { r.maintain().await });
    Ok(Json(json!({"ok": true, "model": model, "warm_sessions": ai.runner.warm_count()})))
}

// ------------------------------------------------------------------ streaming features

async fn h_chat(Json(req): Json<ChatReq>) -> ApiResult<Response> {
    let ai = get_ai()?;
    ai.require()?;
    if req.message.trim().is_empty() && req.attachments.is_empty() {
        return Err(ApiError::bad("message required"));
    }
    Ok(sse::stream(ai, move |a| features::chat_job(a, req)))
}

async fn h_ask(Json(req): Json<AskReq>) -> ApiResult<Response> {
    let ai = get_ai()?;
    ai.require()?;
    Ok(sse::stream(ai, move |a| features::ask_job(a, req)))
}

async fn h_vision(Json(req): Json<VisionReq>) -> ApiResult<Response> {
    let ai = get_ai()?;
    ai.require()?;
    Ok(sse::stream(ai, move |a| features::vision_job(a, req)))
}

async fn h_summarize(body: Option<Json<SummarizeReq>>) -> ApiResult<Response> {
    let ai = get_ai()?;
    ai.require()?;
    let req = body.map(|b| b.0).unwrap_or_default();
    Ok(sse::stream(ai, move |a| features::summarize_job(a, req)))
}

async fn h_process(Json(req): Json<ProcessReq>) -> ApiResult<Response> {
    let ai = get_ai()?;
    ai.require()?;
    Ok(sse::stream(ai, move |a| features::process_job(a, req)))
}

async fn h_log(Json(req): Json<LogReq>) -> ApiResult<Response> {
    let ai = get_ai()?;
    ai.require()?;
    Ok(sse::stream(ai, move |a| features::log_job(a, req)))
}

async fn h_explain_event(Json(req): Json<features::ExplainEventReq>) -> ApiResult<Response> {
    let ai = get_ai()?;
    ai.require()?;
    if req.event.as_ref().is_none_or(|e| !e.is_object()) && req.id.is_none() {
        return Err(ApiError::bad("event or id required"));
    }
    Ok(sse::stream(ai, move |a| features::explain_event_job(a, req)))
}

// ------------------------------------------------------------------ JSON features

async fn h_command(Json(req): Json<CommandReq>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    ai.require()?;
    ai.runner.touch(&req.model.clone().unwrap_or_else(|| ai.cfg().fast_model), Some(prompts::COMMAND_SCHEMA));
    Ok(Json(features::command(ai, req).await?))
}

async fn h_fan_curve(headers: HeaderMap, Json(mut req): Json<FanReq>) -> ApiResult<Response> {
    let ai = get_ai()?;
    ai.require()?;
    if req.goal.trim().is_empty() {
        return Err(ApiError::bad("goal required"));
    }
    req.stream |= headers.get(header::ACCEPT).and_then(|v| v.to_str().ok()).is_some_and(|v| v.contains("text/event-stream"));
    if req.stream {
        return Ok(sse::stream(ai, move |a| features::fan_curve_job(a, req)));
    }
    Ok(Json(features::fan_curve(ai, req).await?).into_response())
}

async fn h_automation(Json(req): Json<AutomationReq>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    ai.require()?;
    if req.text.trim().is_empty() {
        return Err(ApiError::bad("text required"));
    }
    Ok(Json(features::automation(ai, req).await?))
}

async fn h_shortcut(Json(req): Json<features::ShortcutReq>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    ai.require()?;
    if req.text.trim().is_empty() {
        return Err(ApiError::bad("text required"));
    }
    Ok(Json(features::shortcut(ai, req).await?))
}

// ------------------------------------------------------------------ threads

#[derive(Deserialize, Default)]
struct ThreadsQ {
    #[serde(default)]
    q: Option<String>,
}

async fn h_threads(Query(q): Query<ThreadsQ>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    match q.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(query) => {
            let query = query.to_string();
            let a = ai.clone();
            let hits = tokio::task::spawn_blocking(move || a.threads.search(&query)).await.map_err(ApiError::internal)?;
            Ok(Json(json!({"threads": hits})))
        }
        None => Ok(Json(json!({"threads": ai.threads.list()}))),
    }
}

#[derive(Deserialize, Default)]
struct ForkReq {
    #[serde(default)]
    keep: Option<usize>,
}

async fn h_fork_thread(Path(id): Path<String>, body: Option<Json<ForkReq>>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    let keep = body.and_then(|b| b.0.keep);
    let s = ai.threads.fork(&id, keep).ok_or_else(|| ApiError::NotFound(format!("thread {id}")))?;
    Ok(Json(serde_json::to_value(s)?))
}

async fn h_thread(Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    let t = ai.threads.get(&id).ok_or_else(|| ApiError::NotFound(format!("thread {id}")))?;
    Ok(Json(serde_json::to_value(t)?))
}

#[derive(Deserialize)]
struct ThreadPatch {
    title: Option<String>,
    /// `null` clears the per-thread model (use the default); omit to keep it.
    #[serde(default, deserialize_with = "double_option")]
    model: Option<Option<String>>,
    #[serde(default)]
    pinned: Option<bool>,
}

fn double_option<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

async fn h_patch_thread(Path(id): Path<String>, Json(p): Json<ThreadPatch>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    if p.title.as_deref().is_some_and(|t| t.trim().is_empty()) {
        return Err(ApiError::bad("title must not be empty"));
    }
    let s = ai.threads.update(&id, p.title.as_deref(), p.model, p.pinned).ok_or_else(|| ApiError::NotFound(format!("thread {id}")))?;
    Ok(Json(serde_json::to_value(s)?))
}

async fn h_title_thread(Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    ai.require()?;
    let t = ai.threads.get(&id).ok_or_else(|| ApiError::NotFound(format!("thread {id}")))?;
    if t.messages.iter().all(|m| m.text.trim().is_empty()) {
        return Err(ApiError::bad("nothing to title yet"));
    }
    Ok(Json(features::thread_title(ai, t).await?))
}

#[derive(Deserialize)]
struct HistoryQ {
    days: Option<usize>,
    hours: Option<usize>,
}

async fn h_usage_history(Query(q): Query<HistoryQ>) -> ApiResult<Json<Value>> {
    get_ai()?;
    if let Some(h) = q.hours {
        return Ok(Json(crate::usage_log::history_hours(h)));
    }
    Ok(Json(crate::usage_log::history(q.days.unwrap_or(14))))
}

async fn h_usage_reset() -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    ai.runner.reset_stats();
    crate::usage_log::reset();
    ai.ctx.timeline().info("ai", "AI usage history cleared");
    Ok(Json(json!({"ok": true, "reset_ms": ao_core::now_ms()})))
}

async fn h_delete_thread(Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    if !ai.threads.delete(&id) {
        return Err(ApiError::NotFound(format!("thread {id}")));
    }
    Ok(Json(json!({"ok": true})))
}

// ------------------------------------------------------------------ memory

async fn h_memory() -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    Ok(Json(json!({"items": ai.memory.list()})))
}

async fn h_put_memory(Json(body): Json<Value>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    let items = ai.memory.replace(body.get("items").unwrap_or(&Value::Null)).map_err(ApiError::bad)?;
    Ok(Json(json!({"items": items})))
}

// ------------------------------------------------------------------ briefing / anomalies

async fn h_briefing() -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    if ai.ready() {
        briefing::refresh_if_stale(&ai);
    }
    Ok(Json(json!({"briefing": ai.briefing.latest()})))
}

async fn h_briefing_refresh() -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    ai.require()?;
    let b = briefing::refresh(&ai).await.map_err(ApiError::internal)?;
    Ok(Json(json!({"briefing": b})))
}

async fn h_anomalies() -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    let cfg = ai.cfg();
    Ok(Json(json!({
        "enabled": cfg.anomalies_enabled,
        "interval_s": cfg.anomaly_interval_s,
        "max_per_hour": cfg.anomaly_max_per_hour,
        // proposals reflect their current status (confirmed/executed/rejected) from the registry
        "recent": ai.anomalies.recent().into_iter().map(|mut a| {
            if let Some(p) = a.proposal.as_ref().and_then(|p| ai.proposals.get(&p.proposal_id)) {
                a.proposal = Some(p);
            }
            a
        }).collect::<Vec<_>>(),
        "last_check": ai.anomalies.last_check(),
    })))
}

#[derive(Deserialize, Default)]
struct CheckReq {
    #[serde(default = "yes")]
    force: bool,
}
fn yes() -> bool {
    true
}

async fn h_anomalies_check(body: Option<Json<CheckReq>>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    ai.require()?;
    let force = body.map(|b| b.0.force).unwrap_or(true);
    Ok(Json(anomalies::check_now(&ai, force).await))
}

// ------------------------------------------------------------------ proposals

async fn h_proposals() -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    Ok(Json(json!({"proposals": ai.proposals.recent()})))
}

#[derive(Deserialize)]
struct ProposalReq {
    proposal_id: String,
}

async fn h_confirm(Json(req): Json<ProposalReq>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    let p = ai.proposals.execute(&ai.ctx, &req.proposal_id).await?;
    Ok(Json(serde_json::to_value(p)?))
}

async fn h_reject(Json(req): Json<ProposalReq>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    let p = ai.proposals.reject(&req.proposal_id)?;
    Ok(Json(serde_json::to_value(p)?))
}

#[derive(Deserialize)]
struct CancelReq {
    request_id: String,
}

async fn h_cancel(Json(req): Json<CancelReq>) -> ApiResult<Json<Value>> {
    let ai = get_ai()?;
    let tok = ai.cancels.lock().remove(&req.request_id);
    match tok {
        Some(t) => {
            t.cancel();
            Ok(Json(json!({"ok": true})))
        }
        None => Err(ApiError::NotFound(format!("request {}", req.request_id))),
    }
}
