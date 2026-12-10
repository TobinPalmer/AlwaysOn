//! Live harness against the real `agy` CLI (not run in CI).
//!
//! `cargo run -p ao-ai --example live` → serves the AI routes (no auth!) on 127.0.0.1:7799 with a
//! fake hub snapshot and a few dummy actions, so the endpoints can be exercised with curl.
use ao_core::actions::spec;
use ao_core::{paths::Paths, Ctx};
use serde_json::{json, Value};
use std::time::Duration;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt().with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "info".into())).init();
    let home = std::env::temp_dir().join("ao-ai-live");
    std::fs::create_dir_all(&home).unwrap();
    let ctx = Ctx::new(Paths { data: home });
    let hub = ctx.hub();
    hub.publish(
        "system",
        json!({"cpu": {"usage": 23.5, "per_core": [20, 30, 25, 19], "freq_mhz": 4200, "name": "AMD Ryzen 9 7945HX", "cores": 16, "threads": 32, "temp_c": 71},
               "mem": {"used": 21_000_000_000u64, "total": 32_000_000_000u64, "swap_used": 0, "swap_total": 8_000_000_000u64},
               "gpu": [{"name": "RTX 4080 Laptop", "usage": 97, "mem_used": 9_000_000_000u64, "mem_total": 12_000_000_000u64, "temp_c": 78, "power_w": 140, "power_limit_w": 150, "fan_pct": 72, "clock_mhz": 2300}],
               "disks": [{"name": "C:", "mount": "C:\\", "used": 800_000_000_000u64, "total": 1_000_000_000_000u64, "fs": "NTFS"}],
               "net": {"rx_bps": 120000, "tx_bps": 40000}, "fans": [{"name": "CPU", "rpm": 4100}, {"name": "GPU", "rpm": 4800}], "uptime_s": 86400, "process_count": 312}),
    );
    hub.publish("perf", json!({"mode": "turbo", "modes": ["silent", "balanced", "turbo"]}));
    hub.publish(
        "miner",
        json!({"state": "running", "coins": [{"id": "kas", "symbol": "KAS", "running": true, "hashrate": 1.9, "hashrate_unit": "GH/s", "accepted": 412, "rejected": 3, "pool": "kaspa.herominers.com", "algo": "kHeavyHash"}],
               "earnings": {"today_usd": 1.42, "daily_usd_estimate": 2.1, "unpaid": 51.2, "unpaid_usd": 6.3}, "uptime_s": 20000}),
    );
    hub.publish("weather", json!({"location": "Seattle", "temp_c": 8, "summary": "Light rain", "high_c": 10, "low_c": 5}));
    ctx.timeline().info("packages", "7 package updates available");
    ctx.timeline().success("miner", "Miner started (KAS)");

    ctx.actions().register(spec("perf.set_mode", "Set performance mode").args(json!({"mode": "silent|balanced|turbo"})), |c: Ctx, a: Value| async move {
        c.hub().publish("perf", json!({"mode": a["mode"], "modes": ["silent", "balanced", "turbo"]}));
        Ok(json!({"ok": true}))
    });
    ctx.actions().register(spec("miner.stop", "Stop mining"), |_c, _a| async move { Ok(json!({"stopped": true})) });
    ctx.actions().register(spec("miner.start", "Start mining"), |_c, _a| async move { Ok(json!({"started": true})) });
    ctx.actions().register(spec("power.shutdown", "Shut down the PC").danger(), |_c, _a| async move { Ok(json!({"would_shutdown": true})) });
    ctx.actions().register(spec("process.kill", "Kill a process").args(json!({"pid": "number"})).danger(), |_c, _a| async move { Ok(json!({"killed": true})) });
    // fake screenshot: returns a base64 image from a file if AO_TEST_IMAGE is set
    if let Ok(p) = std::env::var("AO_TEST_IMAGE") {
        ctx.actions().register(spec("screen.screenshot", "Take a screenshot"), move |_c, _a| {
            let p = p.clone();
            async move {
                use base64::Engine;
                let b = std::fs::read(&p)?;
                Ok(json!({"mime": "image/jpeg", "data_base64": base64::engine::general_purpose::STANDARD.encode(b)}))
            }
        });
    }

    ao_ai::start(ctx.clone()).await;
    for _ in 0..60 {
        if ctx.caps().get("ai").copied().unwrap_or(false) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    println!("caps.ai = {:?}", ctx.caps().get("ai"));
    let app = ao_ai::router().with_state(ctx.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:7799").await.unwrap();
    println!("listening on http://127.0.0.1:7799");
    axum::serve(listener, app).await.unwrap();
}
