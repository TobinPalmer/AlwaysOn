//! `GET /miner/prices?range=24h|7d|all`: coin price history from CoinGecko's
//! `market_chart`, downsampled for the Earnings sparklines and cached per range.

use std::collections::BTreeMap;
use std::sync::Arc;

use ao_core::ApiError;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use parking_lot::Mutex;
use serde_json::{json, Value};

use crate::coins;
use crate::supervisor::Miner;

/// (days query, points returned, cache lifetime ms)
fn range_spec(range: &str) -> Option<(&'static str, usize, i64)> {
    match range {
        "24h" => Some(("1", 48, 10 * 60_000)),
        "7d" => Some(("7", 84, 60 * 60_000)),
        "all" => Some(("365", 366, 6 * 3_600_000)),
        _ => None,
    }
}

struct Cached {
    fetched_ms: i64,
    coins: BTreeMap<String, Vec<(i64, f64)>>,
}

static CACHE: Mutex<BTreeMap<&'static str, Cached>> = Mutex::new(BTreeMap::new());

/// `market_chart` → `[(ts_ms, usd)]`, sorted, positive prices only.
pub fn parse_chart(v: &Value) -> Vec<(i64, f64)> {
    let mut out: Vec<(i64, f64)> = v
        .get("prices")
        .and_then(|p| p.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|p| Some((p.get(0)?.as_f64()? as i64, p.get(1)?.as_f64()?)))
                .filter(|(t, p)| *t > 0 && p.is_finite() && *p > 0.0)
                .collect()
        })
        .unwrap_or_default();
    out.sort_by_key(|p| p.0);
    out
}

/// Pick `n` evenly spaced points (always keeping the first and last).
pub fn downsample(points: &[(i64, f64)], n: usize) -> Vec<(i64, f64)> {
    if points.len() <= n || n < 2 {
        return points.to_vec();
    }
    (0..n).map(|i| points[i * (points.len() - 1) / (n - 1)]).collect()
}

pub fn change_pct(points: &[(i64, f64)]) -> Option<f64> {
    let (first, last) = (points.first()?.1, points.last()?.1);
    (first > 0.0).then(|| ((last - first) / first * 1000.0).round() / 10.0)
}

fn round_price(p: f64) -> f64 {
    let scale = if p < 1.0 { 1e5 } else { 1e2 };
    (p * scale).round() / scale
}

async fn fetch(m: &Miner, days: &str) -> BTreeMap<String, Vec<(i64, f64)>> {
    let mut out = BTreeMap::new();
    for def in coins::COINS {
        let url = format!(
            "https://api.coingecko.com/api/v3/coins/{}/market_chart?vs_currency=usd&days={days}",
            def.coingecko_id
        );
        let Ok(r) = m.web.get(&url).send().await else { continue };
        if !r.status().is_success() {
            continue;
        }
        let Ok(v) = r.json::<Value>().await else { continue };
        let pts = parse_chart(&v);
        if !pts.is_empty() {
            out.insert(def.id.to_string(), pts);
        }
    }
    out
}

/// Errors are full responses: a dead feed is a 503 `{code:'unavailable'}`, which `ApiError` can't express.
pub async fn get(m: Arc<Miner>, range: &str) -> Result<Value, Response> {
    let Some((days, n, ttl)) = range_spec(range) else {
        return Err(ApiError::bad("range should be 24h, 7d or all").into_response());
    };
    let key: &'static str = match range {
        "24h" => "24h",
        "7d" => "7d",
        _ => "all",
    };
    let now = ao_core::now_ms();
    let fresh = CACHE.lock().get(key).is_some_and(|c| now - c.fetched_ms < ttl);
    if !fresh {
        let got = fetch(&m, days).await;
        if !got.is_empty() {
            CACHE.lock().insert(key, Cached { fetched_ms: now, coins: got });
        }
    }
    let cache = CACHE.lock();
    let Some(c) = cache.get(key) else {
        let body = json!({ "error": "Price feed unavailable (CoinGecko unreachable or rate-limited)", "code": "unavailable" });
        return Err((StatusCode::SERVICE_UNAVAILABLE, axum::Json(body)).into_response());
    };
    let live = m.st.lock().p.market.prices.clone();
    let mut coins_out = serde_json::Map::new();
    for (id, pts) in &c.coins {
        let pts = downsample(pts, n);
        let price = live.get(id).copied().or(pts.last().map(|p| p.1)).map(round_price);
        coins_out.insert(
            id.clone(),
            json!({
                "price_usd": price,
                "change_pct": change_pct(&pts),
                "points": pts.iter().map(|(t, p)| json!([t, round_price(*p)])).collect::<Vec<_>>(),
            }),
        );
    }
    Ok(json!({ "range": range, "updated_ms": c.fetched_ms, "coins": coins_out }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_downsamples() {
        let v = json!({"prices": [[3000, 3.0], [1000, 1.0], [2000, 2.0], [4000, -1], [5000, 5.0]], "market_caps": []});
        let pts = parse_chart(&v);
        assert_eq!(pts, vec![(1000, 1.0), (2000, 2.0), (3000, 3.0), (5000, 5.0)]);
        let d = downsample(&pts, 2);
        assert_eq!(d, vec![(1000, 1.0), (5000, 5.0)]);
        assert_eq!(downsample(&pts, 10).len(), 4);
        assert_eq!(change_pct(&pts), Some(400.0));
        assert!(parse_chart(&json!({"error": "rate limited"})).is_empty());
        let many: Vec<_> = (0..1000).map(|i| (i as i64, i as f64 + 1.0)).collect();
        let d = downsample(&many, 48);
        assert_eq!(d.len(), 48);
        assert_eq!(d[0].0, 0);
        assert_eq!(d[47].0, 999);
        assert!(range_spec("1y").is_none());
        assert_eq!(round_price(0.123456), 0.12346);
    }
}
