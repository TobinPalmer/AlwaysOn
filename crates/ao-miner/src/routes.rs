//! HTTP routes (mounted under `/api/v1`, behind auth).
use axum::extract::{Path, Query};
use axum::routing::{get, post};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use ao_core::{ApiError, ApiResult, ModRouter};

use crate::config::MinerConfig;
use crate::supervisor::Miner;

fn miner() -> ApiResult<std::sync::Arc<Miner>> {
    crate::global().ok_or_else(|| ApiError::Conflict("miner module not started".into()))
}

#[derive(Deserialize, Default)]
struct CoinsBody {
    #[serde(default)]
    coins: Option<Vec<String>>,
}

fn coins_of(body: Option<Json<Value>>) -> ApiResult<Option<Vec<String>>> {
    match body {
        None => Ok(None),
        Some(Json(Value::Null)) => Ok(None),
        Some(Json(v)) => Ok(serde_json::from_value::<CoinsBody>(v).map_err(|e| ApiError::bad(e.to_string()))?.coins),
    }
}

async fn status() -> ApiResult<Json<Value>> {
    Ok(Json(miner()?.status()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LockedInBody { enabled: bool }

async fn locked_in_status() -> ApiResult<Json<Value>> {
    let m = miner()?;
    Ok(Json(serde_json::to_value(crate::locked_in::status(&m).await).map_err(ApiError::internal)?))
}

async fn locked_in_set(Json(body): Json<LockedInBody>) -> ApiResult<Json<Value>> {
    let m = miner()?;
    Ok(Json(serde_json::to_value(crate::locked_in::set(&m, body.enabled).await?).map_err(ApiError::internal)?))
}

async fn start(body: Option<Json<Value>>) -> ApiResult<Json<Value>> {
    Ok(Json(miner()?.start(coins_of(body)?).await?))
}

async fn stop(body: Option<Json<Value>>) -> ApiResult<Json<Value>> {
    Ok(Json(miner()?.stop(coins_of(body)?).await?))
}

async fn restart(body: Option<Json<Value>>) -> ApiResult<Json<Value>> {
    Ok(Json(miner()?.restart(coins_of(body)?).await?))
}

async fn pause(body: Option<Json<Value>>) -> ApiResult<Json<Value>> {
    Ok(Json(miner()?.pause(coins_of(body)?, true).await?))
}

async fn resume(body: Option<Json<Value>>) -> ApiResult<Json<Value>> {
    Ok(Json(miner()?.pause(coins_of(body)?, false).await?))
}

async fn coin_action(Path((id, action)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    let m = miner()?;
    if action == "takeover" {
        return Ok(Json(m.takeover(&id).await?));
    }
    let coins = Some(vec![id]);
    Ok(Json(match action.as_str() {
        "start" => m.start(coins).await?,
        "stop" => m.stop(coins).await?,
        "restart" => m.restart(coins).await?,
        "pause" => m.pause(coins, true).await?,
        "resume" => m.pause(coins, false).await?,
        _ => return Err(ApiError::NotFound(format!("action '{action}'"))),
    }))
}

#[derive(Deserialize)]
struct RangeQ {
    range: Option<String>,
}

async fn history(Query(q): Query<RangeQ>) -> ApiResult<Json<Value>> {
    let m = miner()?;
    let range = q.range.unwrap_or_else(|| "24h".into());
    let now = ao_core::now_ms();
    let (from, step, mut points) = m.hist.lock().query(&range, now).ok_or_else(|| ApiError::bad("range must be 1h, 6h, 24h, 7d or 30d"))?;
    for point in &mut points {
        point.hashrate.retain(|id, _| id == "prl");
        point.accepted.retain(|id, _| id == "prl");
        point.earned.retain(|id, _| id == "prl");
    }
    Ok(Json(json!({ "range": range, "from_ms": from, "to_ms": now, "step_s": step / 1000, "points": points })))
}

#[derive(Deserialize)]
struct RefreshQ {
    refresh: Option<String>,
}

async fn earnings(Query(q): Query<RefreshQ>) -> ApiResult<Json<Value>> {
    let m = miner()?;
    if q.refresh.as_deref().is_some_and(|r| r == "1" || r == "true") {
        m.refresh_market(true).await;
    }
    Ok(Json(m.earnings_report()))
}

async fn get_config() -> ApiResult<Json<Value>> {
    let m = miner()?;
    let cfg = m.st.lock().cfg.clone();
    Ok(Json(serde_json::to_value(cfg).map_err(ApiError::internal)?))
}

async fn put_config(Json(v): Json<Value>) -> ApiResult<Json<Value>> {
    let cfg: MinerConfig = serde_json::from_value(v).map_err(|e| ApiError::bad(format!("invalid config: {e}")))?;
    Ok(Json(miner()?.put_config(cfg).await?))
}

#[derive(Deserialize)]
struct LogQ {
    lines: Option<usize>,
    coin: Option<String>,
}

async fn log(Query(q): Query<LogQ>) -> ApiResult<Json<Value>> {
    let lines = q.lines.unwrap_or(200).clamp(1, 2000);
    Ok(Json(json!({ "lines": miner()?.log_tail(lines, q.coin.as_deref()) })))
}

#[derive(Deserialize, Default)]
struct ImportBody {
    #[serde(default)]
    force: bool,
}

async fn import_legacy(body: Option<Json<ImportBody>>) -> ApiResult<Json<Value>> {
    let force = body.map(|b| b.0.force).unwrap_or(false);
    miner()?.import_legacy(force).await.map(Json).map_err(|e| ApiError::bad(e.to_string()))
}

async fn import_legacy_preview() -> ApiResult<Json<Value>> {
    Ok(Json(miner()?.import_legacy_preview().await?))
}

#[derive(Deserialize, Default)]
struct OverrideBody {
    minutes: Option<f64>,
    until: Option<String>,
}

async fn override_rules(body: Option<Json<OverrideBody>>) -> ApiResult<Json<Value>> {
    let b = body.map(|b| b.0).unwrap_or_default();
    Ok(Json(miner()?.override_rules(b.minutes, b.until).await?))
}

async fn switches() -> ApiResult<Json<Value>> {
    Ok(Json(miner()?.switches()))
}

#[derive(Deserialize)]
struct PoolTestBody {
    url: String,
}

async fn pool_test(Json(b): Json<PoolTestBody>) -> ApiResult<Json<Value>> {
    Ok(Json(crate::extras::pool_test(&b.url).await?))
}

async fn prices(Query(q): Query<RangeQ>) -> Result<Json<Value>, axum::response::Response> {
    use axum::response::IntoResponse;
    let m = miner().map_err(|e| e.into_response())?;
    crate::prices::get(m, q.range.as_deref().unwrap_or("24h")).await.map(Json)
}

#[derive(Deserialize)]
struct KindQ {
    kind: Option<String>,
}

async fn installed_apps(Query(q): Query<KindQ>) -> ApiResult<Json<Value>> {
    Ok(Json(crate::games::installed(q.kind.as_deref()).await?))
}

#[derive(Deserialize)]
struct IdQ {
    id: String,
}

async fn installed_icon(Query(q): Query<IdQ>) -> ApiResult<axum::response::Response> {
    crate::games::icon(&q.id).await
}

async fn bench_get() -> ApiResult<Json<Value>> {
    Ok(Json(crate::bench::get(&*miner()?)))
}

async fn bench_start(body: Option<Json<Value>>) -> ApiResult<Json<Value>> {
    Ok(Json(crate::bench::start(miner()?, body.map(|b| b.0).unwrap_or(Value::Null)).await?))
}

async fn bench_cancel() -> ApiResult<Json<Value>> {
    miner()?;
    Ok(Json(crate::bench::cancel()))
}

// ---- compatibility with the old Python dashboard (`/api/status`, Zebar widget) ----

async fn compat_status() -> ApiResult<Json<Value>> {
    Ok(Json(miner()?.compat_status()))
}

async fn compat_action(Path(action): Path<String>) -> Json<Value> {
    let m = match miner() {
        Ok(m) => m,
        Err(e) => return Json(json!({ "ok": false, "message": e.to_string() })),
    };
    let r = match action.as_str() {
        "start" => m.start(None).await,
        "stop" => m.stop(None).await,
        _ => Err(ApiError::NotFound(action.clone())),
    };
    Json(match r {
        Ok(_) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "message": e.to_string() }),
    })
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/miner", get(status))
        .route("/miner/locked-in", get(locked_in_status).post(locked_in_set))
        .route("/miner/start", post(start))
        .route("/miner/stop", post(stop))
        .route("/miner/restart", post(restart))
        .route("/miner/pause", post(pause))
        .route("/miner/resume", post(resume))
        .route("/miner/coin/{id}/{action}", post(coin_action))
        .route("/miner/history", get(history))
        .route("/miner/earnings", get(earnings))
        .route("/miner/config", get(get_config).put(put_config))
        .route("/miner/log", get(log))
        .route("/miner/import-legacy", post(import_legacy))
        .route("/miner/import-legacy/preview", get(import_legacy_preview))
        .route("/miner/override", post(override_rules))
        .route("/miner/switches", get(switches))
        .route("/miner/prices", get(prices))
        .route("/apps/installed", get(installed_apps))
        .route("/apps/installed/icon", get(installed_icon))
        .route("/miner/pool/test", post(pool_test))
        .route("/miner/benchmark", get(bench_get).post(bench_start).delete(bench_cancel))
        .route("/miner/compat/status", get(compat_status))
        .route("/miner/compat/{action}", post(compat_action))
}
