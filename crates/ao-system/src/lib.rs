//! System telemetry (CPU/GPU/RAM/disk/net/battery/sensors/fans), processes, power, performance & fan control, network tools, files.
use ao_core::{Ctx, ModRouter};

/// HTTP routes, mounted under `/api/v1` (behind auth).
pub fn router() -> ModRouter {
    axum::Router::new()
}

/// Register actions/capabilities and spawn background tasks. Must return quickly.
pub async fn start(_ctx: Ctx) {}
