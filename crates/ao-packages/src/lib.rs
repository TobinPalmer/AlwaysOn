//! Package managers: winget, apt (WSL), cargo, npm/pnpm, rustup, agy, brew (mac). List upgrades, upgrade with streamed logs.
use ao_core::{Ctx, ModRouter};

/// HTTP routes, mounted under `/api/v1` (behind auth).
pub fn router() -> ModRouter {
    axum::Router::new()
}

/// Register actions/capabilities and spawn background tasks. Must return quickly.
pub async fn start(_ctx: Ctx) {}
