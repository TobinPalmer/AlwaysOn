//! AI via the Antigravity CLI (agy) enterprise subscription: assistant chat, command bar,
//! briefings, explainers, vision, fan curves, automation drafts, anomaly watcher.
//!
//! The model never touches the PC directly: agy runs sandboxed (shell/writes/URL fetch/MCP
//! denied, empty scratch cwd, blocked-tool kill switch) and can only *propose* AlwaysOn actions,
//! which our code validates and executes (see `protocol`). See docs/AI.md.
pub mod agy;
mod anomalies;
mod api;
mod briefing;
pub mod config;
pub mod context;
mod features;
mod hints;
mod memory;
pub mod prompts;
pub mod protocol;
pub mod runner;
mod sse;
mod threads;
mod usage_log;

use ao_core::actions::spec;
use ao_core::{ApiError, Ctx, ModRouter};
use parking_lot::{Mutex, RwLock};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

use config::AiConfig;

pub struct Ai {
    pub ctx: Ctx,
    pub cfg: Arc<RwLock<AiConfig>>,
    pub agy: agy::AgyRef,
    pub runner: runner::RunnerRef,
    pub proposals: protocol::Proposals,
    pub threads: threads::Threads,
    pub memory: memory::Memory,
    pub cancels: Mutex<HashMap<String, CancellationToken>>,
    pub briefing: briefing::BriefingState,
    pub anomalies: anomalies::AnomalyState,
    pub last_request: Mutex<Option<Instant>>,
    pub started: Instant,
}

static AI: OnceLock<Arc<Ai>> = OnceLock::new();

/// The AI module, if started.
pub fn instance() -> Option<Arc<Ai>> {
    AI.get().cloned()
}

impl Ai {
    pub fn cfg(&self) -> AiConfig {
        self.cfg.read().clone()
    }

    pub fn ready(&self) -> bool {
        self.cfg.read().enabled && self.agy.path().is_some()
    }

    /// Error unless agy is available.
    pub fn require(&self) -> Result<(), ApiError> {
        if !self.cfg.read().enabled {
            return Err(ApiError::Conflict("AI is disabled in settings".into()));
        }
        if self.agy.path().is_none() {
            return Err(ApiError::unsupported("agy (Antigravity CLI) not found"));
        }
        *self.last_request.lock() = Some(Instant::now());
        Ok(())
    }

    pub fn save_cfg(&self) {
        let c = self.cfg();
        if let Err(e) = self.ctx.save_module_config("ai", &c) {
            tracing::warn!("ai: saving config failed: {e}");
        }
    }

    /// Remaining quota fraction (0–1) of `model` from the cached `agy models`/`agy usage` data.
    fn cached_quota_of(&self, model: &str) -> Option<f64> {
        self.agy.cached_models()?.into_iter().find(|m| m.id == model)?.quota_remaining
    }

    /// Why background AI is paused right now (cached quota only), `None` when it may run.
    pub fn background_paused(&self) -> Option<String> {
        let cfg = self.cfg();
        let model = cfg.background_model_at(ao_core::now_ms());
        let remaining = self.cached_quota_of(&model);
        config::quota_below(cfg.pause_background_below_pct, remaining).then(|| {
            format!(
                "Background AI paused: {model} has {:.0}% quota left (pauses under {}%)",
                remaining.unwrap_or(0.0) * 100.0,
                cfg.pause_background_below_pct
            )
        })
    }

    /// Model for a background job (briefing, anomaly watch), or `Err(reason)` while background AI
    /// is paused because that model's quota is under `pause_background_below_pct`. Refreshes the
    /// (5-minute cached) quota first so the gate doesn't act on stale numbers.
    pub async fn background_model(&self) -> Result<String, String> {
        let cfg = self.cfg();
        if cfg.pause_background_below_pct > 0 {
            let _ = tokio::time::timeout(Duration::from_secs(50), self.agy.quota(&cfg, false)).await;
            if self.agy.cached_models().is_none() {
                let _ = tokio::time::timeout(Duration::from_secs(50), self.agy.models(&cfg, false)).await;
            }
        }
        match self.background_paused() {
            Some(reason) => Err(reason),
            None => Ok(cfg.background_model_at(ao_core::now_ms())),
        }
    }

    /// One-shot, non-streaming generation (used by actions/background jobs).
    pub async fn generate(&self, feature: &'static str, model: String, prompt: String, schema: Option<runner::Schema>) -> Result<runner::TurnResult, String> {
        self.runner.run(runner::TurnSpec { feature, model, schema, prompt, timeout: None }, None, CancellationToken::new()).await
    }
}

/// HTTP routes, mounted under `/api/v1` (behind auth).
pub fn router() -> ModRouter {
    api::router()
}

fn get_ai() -> Result<Arc<Ai>, ApiError> {
    instance().ok_or_else(|| ApiError::unsupported("AI module not started"))
}

/// Register actions/capabilities and spawn background tasks. Must return quickly.
pub async fn start(ctx: Ctx) {
    let cfg: AiConfig = ctx.module_config("ai");
    let cfg = Arc::new(RwLock::new(cfg));
    let agy = agy::Agy::new(ctx.clone());
    let runner = runner::Runner::new(agy.clone(), cfg.clone());
    usage_log::init(ctx.paths().sub("ai"));
    let ai = Arc::new(Ai {
        ctx: ctx.clone(),
        cfg: cfg.clone(),
        agy: agy.clone(),
        runner,
        proposals: Default::default(),
        threads: threads::Threads::new(ctx.paths().sub("ai").join("threads")),
        memory: memory::Memory::load(ctx.paths().sub("ai").join("memory.json")),
        cancels: Default::default(),
        briefing: briefing::BriefingState::load(&ctx),
        anomalies: Default::default(),
        last_request: Mutex::new(None),
        started: Instant::now(),
    });
    if AI.set(ai.clone()).is_err() {
        return;
    }
    ctx.set_cap("ai", false);
    if let Some(b) = ai.briefing.latest() {
        ctx.hub().publish("ai.briefing", b);
    }
    register_actions(&ctx);

    // Detection + background loops (never block startup).
    let a = ai.clone();
    tokio::spawn(async move {
        let c = a.cfg();
        let found = if c.enabled { a.agy.detect(&c).await } else { None };
        a.ctx.set_cap("ai", found.is_some());
        match &found {
            Some(p) => tracing::info!("ai: using agy at {p}"),
            None => return,
        }
        // warm metadata caches
        let a2 = a.clone();
        tokio::spawn(async move {
            let c = a2.cfg();
            let _ = a2.agy.quota(&c, false).await;
            if let Err(e) = a2.agy.models(&c, false).await {
                tracing::warn!("ai: listing models failed: {e}");
            }
        });
        // runner maintenance
        let a3 = a.clone();
        tokio::spawn(async move {
            let mut tick = 0u64;
            loop {
                tokio::time::sleep(Duration::from_secs(20)).await;
                a3.runner.maintain().await;
                tick += 1;
                if tick.is_multiple_of(90) {
                    let c = a3.cfg();
                    a3.agy.cleanup_attachments(&c, 60).await;
                }
            }
        });
        briefing::spawn_loop(a.clone());
        anomalies::spawn_loop(a.clone());
    });
}

fn register_actions(ctx: &Ctx) {
    ctx.actions().register(
        spec("ai.ask", "Ask the AI assistant a question about this PC (returns text)").args(json!({"question": "string", "topic": "string?", "data": "any?"})),
        |_ctx, args: Value| async move {
            let ai = get_ai()?;
            ai.require()?;
            let q = args.get("question").and_then(Value::as_str).unwrap_or("").to_string();
            if q.trim().is_empty() {
                return Err(ApiError::bad("question required"));
            }
            let prompt = features::ask_prompt(&ai, args.get("topic").and_then(Value::as_str).unwrap_or("question"), Some(&q), args.get("data").unwrap_or(&Value::Null));
            let model = ai.cfg().fast_model;
            let r = ai.generate("action", model, prompt, None).await.map_err(ApiError::internal)?;
            let (text, _) = protocol::split_actions(&r.text);
            Ok(json!({"text": text, "model": r.model}))
        },
    );
    ctx.actions().register(spec("ai.briefing.refresh", "Regenerate the AI briefing of this PC"), |_ctx, _args: Value| async move {
        let ai = get_ai()?;
        ai.require()?;
        let b = briefing::refresh(&ai).await.map_err(ApiError::internal)?;
        Ok(b)
    });
}
