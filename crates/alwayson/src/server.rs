use ao_core::{ApiResult, Ctx};
use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{middleware, Json, Router};
use serde_json::{json, Value};
use tower_http::compression::CompressionLayer;

use crate::{auth, coffeebean, insomnia, saltstraw, timeline_ext, web, ws};

/// Public. `name` = friendly machine name, `addr` = primary LAN address (what pairing URLs use).
/// Paired callers also get `mac` / `wake` (Wake-on-LAN targets) so a relay can wake this PC later;
/// anonymous callers don't (hardware addresses aren't handed to strangers).
async fn health(State(ctx): State<Ctx>, req: axum::extract::Request) -> Json<Value> {
    let hostname = ao_core::os::hostname();
    let mut v = json!({
        "ok": true,
        "app": "alwayson",
        "version": web::build_version(),
        "name": ctx.config().name.unwrap_or_else(|| hostname.clone()),
        "hostname": hostname,
        "addr": auth::lan_ip(),
        // Discovery for the PWA's computers registry (no secrets: a random install id + OS).
        "machine_id": crate::multi::machine_id(&ctx),
        "platform": ao_core::os::OS,
    });
    if auth::is_paired(&ctx, &req) {
        let macs = crate::multi::wake_macs(ctx.hub().latest("network").as_deref());
        v["mac"] = macs.first().and_then(|m| m.get("mac")).cloned().unwrap_or(Value::Null);
        v["wake"] = json!({ "macs": macs, "lan_ip": auth::lan_ip() });
    }
    Json(v)
}

/// Everything the PWA needs at boot: machine identity + capabilities.
async fn info(State(ctx): State<Ctx>) -> Json<Value> {
    let cfg = ctx.config();
    Json(json!({
        "name": cfg.name.clone().unwrap_or_else(ao_core::os::hostname),
        "hostname": ao_core::os::hostname(),
        "machine_id": crate::multi::machine_id(&ctx),
        "os": ao_core::os::OS,
        "version": web::build_version(),
        "started": ctx.started_ms(),
        "caps": ctx.caps(),
        "wsl": { "enabled": cfg.wsl.enabled, "distro": cfg.wsl.distro },
    }))
}

async fn list_actions(State(ctx): State<Ctx>) -> Json<Value> {
    Json(json!({ "actions": ctx.actions().specs() }))
}

async fn run_action(State(ctx): State<Ctx>, Path(id): Path<String>, body: Option<Json<Value>>) -> ApiResult<Json<Value>> {
    let args = body.map(|b| b.0).unwrap_or(Value::Object(Default::default()));
    let out = ctx.actions().run(ctx.clone(), &id, args).await?;
    Ok(Json(out))
}

/// Hub snapshot of every cached topic (used for the very first paint before the WS connects).
async fn snapshot(State(ctx): State<Ctx>) -> Json<Value> {
    let snap = ctx.hub().snapshot();
    Json(serde_json::to_value(snap.iter().map(|(k, v)| (k.clone(), (**v).clone())).collect::<std::collections::BTreeMap<_, _>>()).unwrap_or_default())
}

pub async fn serve(ctx: Ctx) -> anyhow::Result<()> {
    let protected = Router::new()
        .route("/info", get(info))
        .route("/stats", get(crate::stats::summary))
        .merge(timeline_ext::routes())
        .route("/snapshot", get(snapshot))
        .route("/summary", get(crate::multi::summary))
        .route("/actions", get(list_actions))
        .route("/actions/{id}", post(run_action))
        .route("/ws", get(ws::handler))
        .merge(auth::routes())
        .merge(crate::tokens::routes())
        .merge(crate::push::routes())
        .merge(ao_system::router())
        .merge(ao_desktop::router())
        .merge(ao_miner::router())
        .merge(ao_packages::router())
        .merge(ao_extras::router())
        .merge(ao_ai::router())
        .merge(crate::account_defaults::routes())
        .merge(crate::mail::routes())
        .merge(coffeebean::router())
        .merge(insomnia::router())
        .merge(crate::cpx::routes())
        .merge(saltstraw::router());
    #[cfg(target_os="macos")]
    let protected = protected.route("/devices/mac-permissions", post(crate::mac_permissions::permissions));
    crate::workflow::register(&ctx, protected.clone());
    let protected = protected
        .route_layer(middleware::from_fn_with_state(ctx.clone(), auth::require_auth));

    let api = Router::new().route("/health", get(health)).merge(auth::public_routes()).merge(protected);

    let app = Router::new()
        .nest("/api/v1", api)
        .fallback(web::static_handler)
        .layer(CompressionLayer::new())
        // Outermost so preflights never hit auth; lets a PWA served by a sibling agent call us.
        .layer(crate::multi::cors_layer(&ctx))
        .with_state(ctx.clone());

    let cfg = ctx.config();
    let addr = format!("{}:{}", cfg.bind, cfg.port);
    let listener = match tokio::net::TcpListener::bind(&addr).await {
        Ok(l) => l,
        Err(e) => {
            tracing::error!("cannot bind {addr}: {e} (is another AlwaysOn running?)");
            anyhow::bail!("cannot bind {addr}: {e}");
        }
    };
    tracing::info!("AlwaysOn listening on http://{addr}");
    axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await?;
    Ok(())
}
