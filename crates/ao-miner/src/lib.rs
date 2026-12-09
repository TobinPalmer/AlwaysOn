//! Crypto miner supervisor (Rust port of the Python Pearl/BzMiner project): bzminer processes, pool stats, earnings, thermal guard, mining time.
use ao_core::{Ctx, ModRouter};

/// HTTP routes, mounted under `/api/v1` (behind auth).
pub fn router() -> ModRouter {
    axum::Router::new()
}

/// Register actions/capabilities and spawn background tasks. Must return quickly.
pub async fn start(_ctx: Ctx) {}
