//! System telemetry (CPU/GPU/RAM/disk/net/battery/sensors/fans), processes, power, performance & fan control, network tools, files.
use ao_core::{Ctx, ModRouter};

mod battery;
mod battery_care;
mod batteryapps;
mod config;
mod eventlog;
#[cfg(target_os = "macos")]
mod fan_boost;
#[cfg(target_os = "macos")]
pub use fan_boost::helper as fan_helper;
mod files;
mod gpu;
mod lanwatch;
mod lighting;
mod netextra;
mod network;
mod perf;
mod perfprofiles;
mod perfx;
mod platform;
mod power;
mod powerinfo;
mod processes;
mod procmeta;
mod procstats;
mod startup;
mod telemetry;
mod util;
mod wifi;

/// HTTP routes, mounted under `/api/v1` (behind auth).
pub fn router() -> ModRouter {
    axum::Router::new()
        .merge(telemetry::router())
        .merge(perf::router())
        .merge(perfx::router())
        .merge(perfprofiles::router())
        .merge(battery_care::router())
        .merge(batteryapps::router())
        .merge(processes::router())
        .merge(procmeta::router())
        .merge(startup::router())
        .merge(power::router())
        .merge(powerinfo::router())
        .merge(network::router())
        .merge(wifi::router())
        .merge(netextra::router())
        .merge(lanwatch::router())
        .merge(lighting::router())
        .merge(eventlog::router())
        .merge(files::router())
}

/// Register actions/capabilities and spawn background tasks. Must return quickly.
pub async fn start(ctx: Ctx) {
    telemetry::start(&ctx);
    perf::start(&ctx);
    perfx::start(&ctx);
    perfprofiles::start(&ctx);
    battery_care::start(&ctx);
    batteryapps::start(&ctx);
    processes::start(&ctx);
    procmeta::start(&ctx);
    startup::start(&ctx);
    power::start(&ctx);
    powerinfo::start(&ctx);
    network::start(&ctx);
    wifi::start(&ctx);
    netextra::start(&ctx);
    lanwatch::start(&ctx);
    lighting::start(&ctx);
    eventlog::start(&ctx);
    files::start(&ctx);
}

#[cfg(test)]
mod tests {
    /// axum panics on overlapping routes when the router is built; catch that here.
    #[test]
    fn router_builds() {
        let _ = super::router();
    }
}
