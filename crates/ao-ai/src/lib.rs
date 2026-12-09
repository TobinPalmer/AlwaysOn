//! AI via the Antigravity CLI (agy) enterprise subscription: assistant chat, briefings, explainers, vision, automations authoring.
use ao_core::{Ctx, ModRouter};

/// HTTP routes, mounted under `/api/v1` (behind auth).
pub fn router() -> ModRouter {
    axum::Router::new()
}

/// Register actions/capabilities and spawn background tasks. Must return quickly.
pub async fn start(_ctx: Ctx) {}
