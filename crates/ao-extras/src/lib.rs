//! Extras ported from Zebar: weather, calendar, AI usage quotas, VPN, Bluetooth/AirPods, plus the
//! automations engine, shortcuts and the remote shell.
use ao_core::{Ctx, ModRouter};

pub mod android;
pub mod automations;
pub mod bluetooth;
pub mod calendar;
mod cyberghost;
pub mod eventlog;
pub mod ipvanish;
pub mod platform;
pub mod revert;
pub mod shell;
pub mod shortcuts;
pub mod steps;
pub mod suggestions;
pub mod tailscale;
pub mod tracker;
pub mod usage;
pub mod vpn;
pub mod vpn_tools;
pub mod weather;

/// HTTP routes, mounted under `/api/v1` (behind auth).
pub fn router() -> ModRouter {
    let router = axum::Router::new()
        .merge(android::router())
        .merge(weather::router())
        .merge(calendar::router())
        .merge(usage::router())
        .merge(bluetooth::router())
        .merge(automations::router())
        .merge(suggestions::router())
        .merge(tracker::router())
        .merge(shortcuts::router())
        .merge(shell::router());
    let router = router.merge(vpn::router()).merge(tailscale::router());
    router
}

/// Register actions/capabilities and spawn background tasks. Must return quickly.
pub async fn start(ctx: Ctx) {
    android::start(&ctx);
    weather::start(&ctx);
    calendar::start(&ctx);
    usage::start(&ctx);
    vpn::start(&ctx);
    tailscale::start(&ctx);
    bluetooth::start(&ctx);
    shortcuts::start(&ctx);
    shell::start(&ctx);
    eventlog::start(&ctx);
    automations::start(&ctx);
    suggestions::start(&ctx);
    tracker::start(&ctx);
}
