//! Crypto miner supervisor (Rust port of the Python Pearl/BzMiner project): bzminer processes,
//! pool stats, earnings, thermal guard, schedule/idle rules, mining time and history.
//!
//! See `docs/MINER.md` for behaviour and migration notes and `docs/API.md` (Miner section) for the API.
#![recursion_limit = "256"]
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use ao_core::actions::spec;
use ao_core::{ApiError, Ctx, ModRouter};
use serde_json::{json, Value};

mod asus_fans;
mod bench;
mod bzminer;
mod coins;
mod config;
mod extras;
mod games;
mod gpu;
mod history;
mod legacy;
mod locked_in;
mod locked_in_classify;
mod locked_in_snapshot;
mod locked_in_tree;
mod platform;
mod pool;
mod prices;
mod proc;
mod routes;
mod rules;
mod supervisor;
mod switch;
mod takeover;
mod thermal;
mod tou;

use supervisor::Miner;

static MINER: OnceLock<Arc<Miner>> = OnceLock::new();

pub(crate) fn global() -> Option<Arc<Miner>> {
    MINER.get().cloned()
}

fn miner() -> Result<Arc<Miner>, ApiError> {
    global().ok_or_else(|| ApiError::unsupported("miner module not started"))
}

/// HTTP routes, mounted under `/api/v1` (behind auth).
pub fn router() -> ModRouter {
    routes::router()
}

/// `{"coins": ["prl", ...]}` (optional) from an action argument object.
fn coins_arg(v: &Value) -> Result<Option<Vec<String>>, ApiError> {
    match v.get("coins") {
        None | Some(Value::Null) => Ok(None),
        Some(c) => Ok(Some(serde_json::from_value::<Vec<String>>(c.clone())?)),
    }
}

/// Register actions/capabilities and spawn background tasks. Must return quickly.
pub async fn start(ctx: Ctx) {
    ctx.set_cap("miner", platform::SUPPORTED);
    ctx.set_cap("miner_gpu_power_limit", gpu::available());
    ctx.set_cap("miner_gpu_clock_lock", gpu::available());
    ctx.set_cap("miner_gpu_mem_offset", false);
    ctx.set_cap("miner_benchmark", platform::SUPPORTED);
    ctx.set_cap("miner_installed_games", platform::INSTALLED_GAMES);
    let m = Miner::new(ctx.clone());
    if MINER.set(m.clone()).is_err() {
        tracing::warn!("ao-miner started twice; ignoring");
        return;
    }
    register_actions(&ctx);
    locked_in::init(m.clone());

    if !platform::SUPPORTED {
        m.publish();
        return;
    }

    let sup = m.clone();
    tokio::spawn(async move {
        sup.boot().await;
        loop {
            sup.reconcile().await;
            tokio::time::sleep(sup.tick_interval()).await;
        }
    });

    let mk = m.clone();
    tokio::spawn(async move {
        // Give boot (legacy import, orphan sweep) a head start.
        tokio::time::sleep(Duration::from_secs(5)).await;
        loop {
            mk.refresh_market(false).await;
            tokio::time::sleep(Duration::from_secs(15)).await;
        }
    });
}

fn register_actions(ctx: &Ctx) {
    let a = ctx.actions();
    let coins_doc = json!({"coins": ["prl (optional, default = Pearl)"]});
    a.register(spec("miner.start", "Start crypto mining").args(coins_doc.clone()).danger(), |_ctx, v| async move {
        let coins = coins_arg(&v)?;
        miner()?.start(coins).await
    });
    a.register(spec("miner.stop", "Stop crypto mining").args(coins_doc.clone()), |_ctx, v| async move {
        let coins = coins_arg(&v)?;
        miner()?.stop(coins).await
    });
    a.register(spec("miner.restart", "Restart crypto mining").args(coins_doc.clone()).danger(), |_ctx, v| async move {
        let coins = coins_arg(&v)?;
        miner()?.restart(coins).await
    });
    a.register(spec("miner.pause", "Pause crypto mining (keeps the miner process)").args(coins_doc.clone()), |_ctx, v| async move {
        let coins = coins_arg(&v)?;
        miner()?.pause(coins, true).await
    });
    a.register(spec("miner.resume", "Resume paused crypto mining").args(coins_doc).danger(), |_ctx, v| async move {
        let coins = coins_arg(&v)?;
        miner()?.pause(coins, false).await
    });
    a.register(
        spec("miner.set_coins", "Start or stop mining Pearl")
            .args(json!({"coins": ["prl"]}))
            .danger(),
        |_ctx, v| async move {
            let coins = coins_arg(&v)?.ok_or_else(|| ApiError::bad("coins is required"))?;
            miner()?.set_coins(coins).await
        },
    );
    a.register(
        spec("miner.override", "Mine anyway (ignore the mining rules for a while)")
            .args(json!({"minutes": "number? (default 60, 0 cancels)", "until": "string? app_exit | end_of_day"}))
            .danger(),
        |_ctx, v| async move {
            let minutes = v.get("minutes").and_then(Value::as_f64);
            let until = v.get("until").and_then(Value::as_str).map(String::from);
            miner()?.override_rules(minutes, until).await
        },
    );
    a.register(
        spec("miner.set_config", "Change a coin's miner settings")
            .args(json!({"coin": "prl", "gpu_intensity": "number? 0-32 (0 = BzMiner default)", "extra_args": ["string? extra BzMiner arguments"]}))
            .danger(),
        |_ctx, v| async move { miner()?.set_coin_config(&v).await },
    );
    a.register(
        spec("miner.set_thermal", "Set the miner's GPU temperature limit")
            .args(json!({"limit_c": "number: GPU stop temperature (°C), 50-100"}))
            .danger(),
        |_ctx, v| async move {
            let c = v.get("limit_c").and_then(Value::as_f64).ok_or_else(|| ApiError::bad("limit_c is required"))?;
            miner()?.set_thermal_limit(c).await
        },
    );
    a.register(
        spec("gpu.set_power_limit", "Set the GPU power limit")
            .args(json!({"watts": "number | null (null = driver default)", "gpu": "number? (only 0)"}))
            .danger(),
        |_ctx, v| async move {
            if v.get("gpu").and_then(Value::as_u64).is_some_and(|g| g != 0) {
                return Err(ApiError::bad("only GPU 0 is supported"));
            }
            let watts = match v.get("watts") {
                None => return Err(ApiError::bad("watts is required (null = driver default)")),
                Some(Value::Null) => None,
                Some(w) => Some(w.as_f64().ok_or_else(|| ApiError::bad("watts must be a number"))?),
            };
            miner()?.set_power_limit(watts).await
        },
    );
}
