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

mod bzminer;
mod coins;
mod config;
mod history;
mod legacy;
mod platform;
mod pool;
mod proc;
mod routes;
mod rules;
mod supervisor;
mod thermal;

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
    let m = Miner::new(ctx.clone());
    if MINER.set(m.clone()).is_err() {
        tracing::warn!("ao-miner started twice; ignoring");
        return;
    }
    register_actions(&ctx);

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
    let coins_doc = json!({"coins": ["coin id: prl | erg | xmr (optional, default = configured coins)"]});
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
        spec("miner.set_coins", "Choose which coins are mined")
            .args(json!({"coins": ["coin id: prl | erg | xmr"]}))
            .danger(),
        |_ctx, v| async move {
            let coins = coins_arg(&v)?.ok_or_else(|| ApiError::bad("coins is required"))?;
            miner()?.set_coins(coins).await
        },
    );
}
