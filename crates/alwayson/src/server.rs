use ao_core::{ApiResult, Ctx};
use axum::extract::{Path, Query, State};
use axum::routing::{get, post};
use axum::{middleware, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use tower_http::compression::CompressionLayer;

use crate::{auth, web, ws};

async fn health() -> Json<Value> {
    Json(json!({ "ok": true, "app": "alwayson", "version": env!("CARGO_PKG_VERSION") }))
}

/// Everything the PWA needs at boot: machine identity + capabilities.
async fn info(State(ctx): State<Ctx>) -> Json<Value> {
    let cfg = ctx.config();
    Json(json!({
        "name": cfg.name.clone().unwrap_or_else(ao_core::os::hostname),
        "hostname": ao_core::os::hostname(),
        "os": ao_core::os::OS,
        "version": env!("CARGO_PKG_VERSION"),
        "started": ctx.started_ms(),
        "caps": ctx.caps(),
        "wsl": { "enabled": cfg.wsl.enabled, "distro": cfg.wsl.distro },
    }))
}

#[derive(Deserialize)]
struct TimelineParams {
    #[serde(default = "default_limit")]
    limit: usize,
    since: Option<i64>,
    before: Option<i64>,
    /// Comma-separated sources.
    source: Option<String>,
    /// Comma-separated levels (`warn` = `warning`).
    level: Option<String>,
    q: Option<String>,
}
fn default_limit() -> usize {
    100
}

fn csv(s: Option<&str>) -> impl Iterator<Item = &str> {
    s.unwrap_or("").split(',').map(str::trim).filter(|x| !x.is_empty())
}

/// `GET /timeline?limit=&since=&before=&source=a,b&level=warning,error&q=` → `{entries}` newest first.
async fn timeline(State(ctx): State<Ctx>, Query(p): Query<TimelineParams>) -> Json<Value> {
    use ao_core::timeline::{Level, TimelineQuery};
    let q = TimelineQuery {
        since: p.since,
        before: p.before,
        sources: csv(p.source.as_deref()).map(String::from).collect(),
        levels: csv(p.level.as_deref()).filter_map(Level::parse).collect(),
        q: p.q,
        limit: p.limit.clamp(1, 500),
    };
    Json(json!({ "entries": ctx.timeline().query(&q) }))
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
        .route("/timeline", get(timeline))
        .route("/snapshot", get(snapshot))
        .route("/actions", get(list_actions))
        .route("/actions/{id}", post(run_action))
        .route("/ws", get(ws::handler))
        .merge(auth::routes())
        .merge(ao_system::router())
        .merge(ao_desktop::router())
        .merge(ao_miner::router())
        .merge(ao_packages::router())
        .merge(ao_extras::router())
        .merge(ao_ai::router())
        .route_layer(middleware::from_fn_with_state(ctx.clone(), auth::require_auth));

    let api = Router::new().route("/health", get(health)).merge(auth::public_routes()).merge(protected);

    let app = Router::new()
        .nest("/api/v1", api)
        .fallback(web::static_handler)
        .layer(CompressionLayer::new())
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
