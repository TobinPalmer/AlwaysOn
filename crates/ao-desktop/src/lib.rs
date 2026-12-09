//! Desktop integration: media/now-playing, volume, brightness, clipboard, notifications, windows, camera/mic/screen streaming, talkback, remote input.
use ao_core::{Ctx, ModRouter};

/// HTTP routes, mounted under `/api/v1` (behind auth).
pub fn router() -> ModRouter {
    axum::Router::new()
}

/// Register actions/capabilities and spawn background tasks. Must return quickly.
pub async fn start(_ctx: Ctx) {}
