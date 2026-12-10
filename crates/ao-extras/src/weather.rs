//! Weather via Open-Meteo (forecast + air quality). Location from config or IP geolocation.
use ao_core::actions::spec;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Query, State};
use axum::routing::{get, post};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct WeatherConfig {
    pub enabled: bool,
    /// Fixed location; when unset the approximate IP location is used (cached 24 h).
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub location_name: Option<String>,
    /// `imperial` (°F, mph, inch) or `metric` (°C, km/h, mm).
    pub units: String,
    pub interval_min: u64,
}

impl Default for WeatherConfig {
    fn default() -> Self {
        Self { enabled: true, latitude: None, longitude: None, location_name: None, units: "imperial".into(), interval_min: 15 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Location {
    pub latitude: f64,
    pub longitude: f64,
    pub name: String,
    pub source: String,
    pub fetched_ms: i64,
}

fn cache_file(ctx: &Ctx) -> std::path::PathBuf {
    ctx.paths().sub("extras").join("weather-location.json")
}

async fn location(ctx: &Ctx, c: &WeatherConfig) -> anyhow::Result<Location> {
    if let (Some(lat), Some(lon)) = (c.latitude, c.longitude) {
        return Ok(Location { latitude: lat, longitude: lon, name: c.location_name.clone().unwrap_or_default(), source: "config".into(), fetched_ms: now_ms() });
    }
    if let Ok(t) = std::fs::read_to_string(cache_file(ctx)) {
        if let Ok(l) = serde_json::from_str::<Location>(&t) {
            if now_ms() - l.fetched_ms < 24 * 3600 * 1000 {
                return Ok(l);
            }
        }
    }
    // ipwho.is (what Zebar uses), then ip-api.com
    let mut loc = None;
    if let Ok(r) = ctx.http().get("https://ipwho.is/").timeout(Duration::from_secs(8)).send().await {
        if let Ok(v) = r.json::<Value>().await {
            if v["success"] == true {
                if let (Some(lat), Some(lon)) = (v["latitude"].as_f64(), v["longitude"].as_f64()) {
                    let name = [v["city"].as_str(), v["region_code"].as_str().or(v["country_code"].as_str())].iter().flatten().cloned().collect::<Vec<_>>().join(", ");
                    loc = Some(Location { latitude: lat, longitude: lon, name, source: "ip".into(), fetched_ms: now_ms() });
                }
            }
        }
    }
    if loc.is_none() {
        let v: Value = ctx.http().get("http://ip-api.com/json/").timeout(Duration::from_secs(8)).send().await?.json().await?;
        if let (Some(lat), Some(lon)) = (v["lat"].as_f64(), v["lon"].as_f64()) {
            let name = [v["city"].as_str(), v["region"].as_str()].iter().flatten().cloned().collect::<Vec<_>>().join(", ");
            loc = Some(Location { latitude: lat, longitude: lon, name, source: "ip".into(), fetched_ms: now_ms() });
        }
    }
    let loc = loc.ok_or_else(|| anyhow::anyhow!("approximate location unavailable"))?;
    let _ = std::fs::write(cache_file(ctx), serde_json::to_string(&loc)?);
    Ok(loc)
}

/// WMO weather code → (text, icon name). Icon names are lucide-ish; the UI maps them.
pub fn describe(code: i64, is_day: bool) -> (&'static str, &'static str) {
    match code {
        0 => ("Clear", if is_day { "sun" } else { "moon" }),
        1 => ("Mostly clear", if is_day { "sun" } else { "moon" }),
        2 => ("Partly cloudy", if is_day { "cloud-sun" } else { "cloud-moon" }),
        3 => ("Overcast", "cloud"),
        45 | 48 => ("Fog", "cloud-fog"),
        51 | 53 | 55 => ("Drizzle", "cloud-drizzle"),
        56 | 57 => ("Freezing drizzle", "cloud-drizzle"),
        61 => ("Light rain", "cloud-rain"),
        63 => ("Rain", "cloud-rain"),
        65 => ("Heavy rain", "cloud-rain"),
        66 | 67 => ("Freezing rain", "cloud-hail"),
        71 => ("Light snow", "cloud-snow"),
        73 => ("Snow", "cloud-snow"),
        75 => ("Heavy snow", "cloud-snow"),
        77 => ("Snow grains", "cloud-snow"),
        80..=82 => ("Showers", "cloud-rain"),
        85 | 86 => ("Snow showers", "cloud-snow"),
        95 => ("Thunderstorm", "cloud-lightning"),
        96 | 99 => ("Thunderstorm with hail", "cloud-lightning"),
        _ => ("Unknown", "cloud"),
    }
}

fn aqi_category(aqi: f64) -> &'static str {
    match aqi as i64 {
        ..=50 => "Good",
        51..=100 => "Moderate",
        101..=150 => "Unhealthy for sensitive groups",
        151..=200 => "Unhealthy",
        201..=300 => "Very unhealthy",
        _ => "Hazardous",
    }
}

fn col<'a>(v: &'a Value, block: &str, key: &str) -> &'a [Value] {
    v[block][key].as_array().map(|a| a.as_slice()).unwrap_or(&[])
}

/// Open-Meteo forecast query for one point.
pub fn forecast_query(lat: f64, lon: f64, imperial: bool) -> Vec<(&'static str, String)> {
    let mut q: Vec<(&str, String)> = vec![
        ("latitude", lat.to_string()),
        ("longitude", lon.to_string()),
        ("current", "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m,surface_pressure,visibility,uv_index,is_day".into()),
        ("hourly", "temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m,relative_humidity_2m,uv_index,is_day,surface_pressure".into()),
        ("daily", "weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max,precipitation_sum,uv_index_max,wind_speed_10m_max".into()),
        ("minutely_15", "precipitation".into()),
        // 15-minute steps around "now": the one ending at the current step, then the next 75 minutes
        ("past_minutely_15", "1".into()),
        ("forecast_minutely_15", "6".into()),
        // hourly: the last 24 h (past_hourly) + the next 48 h; daily stays at forecast_days
        ("past_hours", "24".into()),
        ("forecast_hours", "48".into()),
        ("timezone", "auto".into()),
        ("forecast_days", "10".into()),
    ];
    if imperial {
        q.push(("temperature_unit", "fahrenheit".into()));
        q.push(("wind_speed_unit", "mph".into()));
        q.push(("precipitation_unit", "inch".into()));
    }
    q
}

/// Open-Meteo local ISO ("2026-12-10T19:15") → "wall ms" (the string read as UTC).
fn wall_ms(s: &str) -> Option<i64> {
    chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M").ok().map(|t| t.and_utc().timestamp_millis())
}

fn wall_iso(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms).map(|t| t.format("%Y-%m-%dT%H:%M").to_string()).unwrap_or_default()
}

/// The next 60 minutes of precipitation rate (per hour) from Open-Meteo's 15-minute sums. Each 15-minute value is the
/// sum over the preceding 15 minutes, so minute `t` belongs to the first step ending after it. `None` without 15-minute data.
pub fn minutely(f: &Value, now_ms: i64, imperial: bool) -> Option<Vec<Value>> {
    let steps: Vec<(i64, f64)> = col(f, "minutely_15", "time")
        .iter()
        .zip(col(f, "minutely_15", "precipitation"))
        .filter_map(|(t, p)| Some((wall_ms(t.as_str()?)?, p.as_f64().unwrap_or(0.0))))
        .collect();
    if steps.is_empty() {
        return None;
    }
    let offset = f["utc_offset_seconds"].as_i64().unwrap_or(0) * 1000;
    let t0 = (now_ms + offset).div_euclid(60_000) * 60_000;
    let scale = if imperial { 1000.0 } else { 100.0 };
    let out: Vec<Value> = (0..60)
        .map(|m| t0 + m * 60_000)
        .map_while(|t| steps.iter().find(|(s, _)| *s > t).map(|(_, p)| json!({"time": wall_iso(t), "precip_rate": (p * 4.0 * scale).round() / scale})))
        .collect();
    (!out.is_empty()).then_some(out)
}

/// Pure payload builder (forecast + optional air quality + alerts). `now_ms` is a real epoch.
pub fn build(f: &Value, aq: Option<&Value>, loc: &Location, imperial: bool, alerts: Vec<Value>, now_ms: i64) -> Value {
    let cur = &f["current"];
    let is_day = cur["is_day"].as_i64().unwrap_or(1) == 1;
    let code = cur["weather_code"].as_i64().unwrap_or(-1);
    let (cond, icon) = describe(code, is_day);
    let current = json!({
        "time": cur["time"], "temp": cur["temperature_2m"], "feels_like": cur["apparent_temperature"],
        "humidity": cur["relative_humidity_2m"], "precip": cur["precipitation"], "code": code, "condition": cond, "icon": icon,
        "cloud_cover": cur["cloud_cover"], "wind": cur["wind_speed_10m"], "wind_dir": cur["wind_direction_10m"], "gust": cur["wind_gusts_10m"],
        "pressure": cur["surface_pressure"], "visibility": cur["visibility"], "uv": cur["uv_index"], "is_day": is_day,
    });

    // hourly: next 24 h starting at the current hour; past_hourly: the 24 h before it
    let times = col(f, "hourly", "time");
    let now_s = cur["time"].as_str().unwrap_or("");
    let start = times.iter().position(|t| t.as_str().map(|t| t[..13.min(t.len())] >= now_s[..13.min(now_s.len())]).unwrap_or(false)).unwrap_or(0);
    let row = |i: usize| {
        let code = col(f, "hourly", "weather_code").get(i).and_then(|v| v.as_i64()).unwrap_or(-1);
        let day = col(f, "hourly", "is_day").get(i).and_then(|v| v.as_i64()).unwrap_or(1) == 1;
        let (c, ic) = describe(code, day);
        json!({
            "time": times[i], "temp": col(f, "hourly", "temperature_2m").get(i), "feels_like": col(f, "hourly", "apparent_temperature").get(i),
            "precip_prob": col(f, "hourly", "precipitation_probability").get(i), "precip": col(f, "hourly", "precipitation").get(i),
            "code": code, "condition": c, "icon": ic, "wind": col(f, "hourly", "wind_speed_10m").get(i),
            "humidity": col(f, "hourly", "relative_humidity_2m").get(i), "uv": col(f, "hourly", "uv_index").get(i),
            "pressure": col(f, "hourly", "surface_pressure").get(i),
        })
    };
    let hourly: Vec<Value> = (start..(start + 24).min(times.len())).map(row).collect();
    // hours 24–47, so the day sheet can graph all of tomorrow
    let later_hourly: Vec<Value> = ((start + 24).min(times.len())..(start + 48).min(times.len())).map(row).collect();
    let past_hourly: Vec<Value> = (start.saturating_sub(24)..start)
        .filter_map(|i| Some(json!({"time": times[i], "temp": col(f, "hourly", "temperature_2m").get(i)?.as_f64()?, "pressure": col(f, "hourly", "surface_pressure").get(i)})))
        .collect();
    let days = col(f, "daily", "time");
    let daily: Vec<Value> = (0..days.len())
        .map(|i| {
            let code = col(f, "daily", "weather_code").get(i).and_then(|v| v.as_i64()).unwrap_or(-1);
            let (c, ic) = describe(code, true);
            json!({
                "date": days[i], "code": code, "condition": c, "icon": ic,
                "max": col(f, "daily", "temperature_2m_max").get(i), "min": col(f, "daily", "temperature_2m_min").get(i),
                "sunrise": col(f, "daily", "sunrise").get(i), "sunset": col(f, "daily", "sunset").get(i),
                "precip_prob": col(f, "daily", "precipitation_probability_max").get(i), "precip_sum": col(f, "daily", "precipitation_sum").get(i),
                "uv_max": col(f, "daily", "uv_index_max").get(i), "wind_max": col(f, "daily", "wind_speed_10m_max").get(i),
            })
        })
        .collect();
    let aqi = aq.map(|a| {
        let c = &a["current"];
        json!({
            "us_aqi": c["us_aqi"], "category": c["us_aqi"].as_f64().map(aqi_category), "pm2_5": c["pm2_5"], "pm10": c["pm10"],
            "ozone": c["ozone"], "no2": c["nitrogen_dioxide"],
        })
    });
    json!({
        "location": loc,
        "units": if imperial { json!({"temp": "°F", "wind": "mph", "precip": "in", "system": "imperial"}) } else { json!({"temp": "°C", "wind": "km/h", "precip": "mm", "system": "metric"}) },
        "timezone": f["timezone"],
        "current": current,
        "today": daily.first(),
        "hourly": hourly,
        "daily": daily,
        "aqi": aqi,
        "alerts": alerts,
        "minutely": minutely(f, now_ms, imperial),
        "past_hourly": past_hourly,
        "later_hourly": later_hourly,
        "updated_ms": now_ms,
    })
}

fn rfc3339_ms(v: &Value) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(v.as_str()?).ok().map(|t| t.timestamp_millis())
}

fn severity_rank(s: &str) -> u8 {
    match s {
        "extreme" => 3,
        "severe" => 2,
        "moderate" => 1,
        _ => 0,
    }
}

/// NWS `alerts/active?point=` GeoJSON → `WeatherAlert[]` (still-active only, most severe then newest first).
pub fn parse_nws(v: &Value, now_ms: i64, page_url: &str) -> Vec<Value> {
    let mut out: Vec<(u8, i64, Value)> = v["features"]
        .as_array()
        .map(|a| a.as_slice())
        .unwrap_or(&[])
        .iter()
        .filter_map(|f| {
            let p = &f["properties"];
            let id = p["id"].as_str().or(f["id"].as_str())?;
            let event = p["event"].as_str()?;
            let severity = match p["severity"].as_str().unwrap_or("") {
                "Extreme" => "extreme",
                "Severe" => "severe",
                "Moderate" => "moderate",
                _ => "minor",
            };
            let onset = rfc3339_ms(&p["onset"]).or_else(|| rfc3339_ms(&p["effective"])).unwrap_or(now_ms);
            let ends = rfc3339_ms(&p["ends"]).or_else(|| rfc3339_ms(&p["expires"]))?;
            if ends < now_ms {
                return None;
            }
            let mut a = json!({
                "id": id, "event": event, "severity": severity,
                "headline": p["headline"].as_str().unwrap_or(event),
                "description": p["description"].as_str().unwrap_or("").trim(),
                "onset_ms": onset, "ends_ms": ends,
                "sender": p["senderName"].as_str().unwrap_or("National Weather Service"),
                "url": page_url,
            });
            if let Some(i) = p["instruction"].as_str().map(str::trim).filter(|i| !i.is_empty()) {
                a["instruction"] = json!(i);
            }
            Some((severity_rank(severity), onset, a))
        })
        .collect();
    out.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
    out.into_iter().map(|(_, _, a)| a).collect()
}

/// Rough US bounding boxes (lower 48, Alaska, Hawaii, Puerto Rico); NWS answers 400 outside its area anyway.
fn in_us(lat: f64, lon: f64) -> bool {
    (24.0..=50.0).contains(&lat) && (-125.5..=-66.0).contains(&lon)
        || (51.0..=72.0).contains(&lat) && (-170.0..=-129.0).contains(&lon)
        || (18.5..=22.5).contains(&lat) && (-161.0..=-154.5).contains(&lon)
        || (17.5..=18.7).contains(&lat) && (-68.0..=-64.5).contains(&lon)
}

/// Official alerts: NWS (keyless) for US points; elsewhere there is no free keyless source, so `[]`.
async fn alerts(ctx: &Ctx, lat: f64, lon: f64) -> Vec<Value> {
    if !in_us(lat, lon) {
        return vec![];
    }
    let r = ctx
        .http()
        .get("https://api.weather.gov/alerts/active")
        .query(&[("point", format!("{lat:.4},{lon:.4}"))])
        .header("User-Agent", "AlwaysOn agent (weather alerts)")
        .header("Accept", "application/geo+json")
        .timeout(Duration::from_secs(8))
        .send()
        .await;
    let v: Option<Value> = match r {
        Ok(r) if r.status().is_success() => r.json().await.ok(),
        _ => None,
    };
    let page = format!("https://forecast.weather.gov/MapClick.php?lat={lat:.4}&lon={lon:.4}");
    v.map(|v| parse_nws(&v, now_ms(), &page)).unwrap_or_default()
}

async fn fetch_for(ctx: &Ctx, loc: Location, imperial: bool) -> anyhow::Result<Value> {
    let q = forecast_query(loc.latitude, loc.longitude, imperial);
    let f: Value = ctx.http().get("https://api.open-meteo.com/v1/forecast").query(&q).send().await?.error_for_status()?.json().await?;
    let aq: Option<Value> = async {
        ctx.http()
            .get("https://air-quality-api.open-meteo.com/v1/air-quality")
            .query(&[("latitude", loc.latitude.to_string()), ("longitude", loc.longitude.to_string()), ("current", "us_aqi,pm2_5,pm10,ozone,nitrogen_dioxide".into()), ("timezone", "auto".into())])
            .send()
            .await
            .ok()?
            .json::<Value>()
            .await
            .ok()
    }
    .await;
    let alerts = alerts(ctx, loc.latitude, loc.longitude).await;
    Ok(build(&f, aq.as_ref(), &loc, imperial, alerts, now_ms()))
}

pub async fn fetch(ctx: &Ctx) -> anyhow::Result<Value> {
    let c: WeatherConfig = ctx.module_config("weather");
    let loc = location(ctx, &c).await?;
    fetch_for(ctx, loc, c.units != "metric").await
}

async fn refresh(ctx: &Ctx) -> ApiResult<Value> {
    match fetch(ctx).await {
        Ok(v) => {
            ctx.hub().publish("weather", &v);
            notify_tick(ctx, &v);
            Ok(v)
        }
        Err(e) => {
            tracing::warn!("weather: {e:#}");
            // keep last good data but flag the error
            let mut last = ctx.hub().latest("weather").map(|v| (*v).clone()).unwrap_or_else(|| json!({}));
            last["error"] = json!(e.to_string());
            last["error_ms"] = json!(now_ms());
            ctx.hub().publish("weather", &last);
            Err(ApiError::internal(e))
        }
    }
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/weather", get(h_get))
        .route("/weather/refresh", post(h_refresh))
        .route("/weather/geocode", get(h_geocode))
        .route("/weather/history", get(h_history))
        .route("/weather/notify", get(h_notify_get).put(h_notify_put))
}

#[derive(Deserialize)]
struct PlaceQuery {
    lat: Option<String>,
    lon: Option<String>,
    name: Option<String>,
    source: Option<String>,
    units: Option<String>,
}

/// Forecasts for other places (`GET /weather?lat&lon`): not published, cached 10 min per rounded point.
static PLACE_CACHE: parking_lot::Mutex<Vec<(String, i64, Value)>> = parking_lot::Mutex::new(Vec::new());
const PLACE_TTL_MS: i64 = 10 * 60 * 1000;

async fn h_get(State(ctx): State<Ctx>, Query(q): Query<PlaceQuery>) -> ApiResult<Json<Value>> {
    if q.lat.is_none() && q.lon.is_none() {
        if let Some(v) = ctx.hub().latest("weather") {
            if v.get("current").is_some() {
                return Ok(Json((*v).clone()));
            }
        }
        return Ok(Json(refresh(&ctx).await?));
    }
    let num = |s: &Option<String>| s.as_deref().and_then(|s| s.trim().parse::<f64>().ok()).filter(|f| f.is_finite());
    let (lat, lon) = match (num(&q.lat), num(&q.lon)) {
        (Some(lat), Some(lon)) if lat.abs() <= 90.0 && lon.abs() <= 180.0 => (lat, lon),
        _ => return Err(ApiError::bad("lat/lon out of range")),
    };
    let imperial = match q.units.as_deref() {
        Some("metric") => false,
        Some("imperial") => true,
        _ => ctx.module_config::<WeatherConfig>("weather").units != "metric",
    };
    let name = q.name.filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "Current location".into());
    let source = q.source.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "query".into());
    let key = format!("{lat:.2},{lon:.2},{imperial}");
    let now = now_ms();
    let hit = PLACE_CACHE.lock().iter().find(|(k, t, _)| *k == key && now - t < PLACE_TTL_MS).map(|(_, _, v)| v.clone());
    let mut v = match hit {
        Some(v) => v,
        None => {
            let loc = Location { latitude: lat, longitude: lon, name: name.clone(), source: source.clone(), fetched_ms: now };
            let v = fetch_for(&ctx, loc, imperial).await.map_err(ApiError::internal)?;
            let mut c = PLACE_CACHE.lock();
            c.retain(|(k, t, _)| *k != key && now - t < PLACE_TTL_MS);
            if c.len() >= 16 {
                c.remove(0);
            }
            c.push((key, now, v.clone()));
            v
        }
    };
    v["location"]["name"] = json!(name);
    v["location"]["source"] = json!(source);
    v["location"]["latitude"] = json!(lat);
    v["location"]["longitude"] = json!(lon);
    Ok(Json(v))
}

async fn h_refresh(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    // force a new IP lookup too
    let _ = std::fs::remove_file(cache_file(&ctx));
    Ok(Json(refresh(&ctx).await?))
}

/// Open-Meteo geocoding response → `GeoResult[]`.
pub fn parse_geocode(v: &Value) -> Vec<Value> {
    v["results"]
        .as_array()
        .map(|a| a.as_slice())
        .unwrap_or(&[])
        .iter()
        .filter_map(|r| {
            let mut g = json!({"name": r["name"].as_str()?, "latitude": r["latitude"].as_f64()?, "longitude": r["longitude"].as_f64()?});
            for (k, src) in [("admin", "admin1"), ("country", "country")] {
                if let Some(s) = r[src].as_str().filter(|s| !s.is_empty()) {
                    g[k] = json!(s);
                }
            }
            Some(g)
        })
        .collect()
}

#[derive(Deserialize)]
struct GeoQuery {
    q: Option<String>,
}

async fn h_geocode(State(ctx): State<Ctx>, Query(q): Query<GeoQuery>) -> ApiResult<Json<Value>> {
    let s = q.q.unwrap_or_default();
    let s = s.trim();
    if s.chars().count() < 2 {
        return Ok(Json(json!({"results": []})));
    }
    let v: Value = ctx
        .http()
        .get("https://geocoding-api.open-meteo.com/v1/search")
        .query(&[("name", s), ("count", "6"), ("language", "en"), ("format", "json")])
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(ApiError::internal)?
        .json()
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(json!({"results": parse_geocode(&v)})))
}

// ---- history

/// Open-Meteo query for the hours before now (`past_days` covers `hours`; at most 92 days).
pub fn history_query(lat: f64, lon: f64, hours: u32, imperial: bool) -> Vec<(&'static str, String)> {
    let mut q: Vec<(&str, String)> = vec![
        ("latitude", lat.to_string()),
        ("longitude", lon.to_string()),
        ("hourly", "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,surface_pressure,is_day".into()),
        ("current", "temperature_2m".into()),
        ("past_days", hours.div_ceil(24).clamp(1, 92).to_string()),
        ("forecast_days", "1".into()),
        ("timezone", "auto".into()),
    ];
    if imperial {
        q.push(("temperature_unit", "fahrenheit".into()));
        q.push(("wind_speed_unit", "mph".into()));
        q.push(("precipitation_unit", "inch".into()));
    }
    q
}

/// The `hours` hourly rows ending at the current hour (oldest first) + `{min, max, precip_sum}`.
pub fn history_points(f: &Value, hours: usize) -> (Vec<Value>, Value) {
    let times = col(f, "hourly", "time");
    let now_s = f["current"]["time"].as_str().unwrap_or("");
    let end = times.iter().position(|t| t.as_str().is_some_and(|t| t[..13.min(t.len())] > now_s[..13.min(now_s.len())])).unwrap_or(times.len());
    let num = |k: &str, i: usize| col(f, "hourly", k).get(i).and_then(Value::as_f64);
    let pts: Vec<Value> = (end.saturating_sub(hours)..end)
        .filter(|&i| num("temperature_2m", i).is_some())
        .map(|i| {
            let code = col(f, "hourly", "weather_code").get(i).and_then(Value::as_i64).unwrap_or(-1);
            let (c, ic) = describe(code, col(f, "hourly", "is_day").get(i).and_then(Value::as_i64).unwrap_or(1) == 1);
            json!({
                "time": times[i], "temp": num("temperature_2m", i), "feels_like": num("apparent_temperature", i),
                "humidity": num("relative_humidity_2m", i), "precip": num("precipitation", i), "wind": num("wind_speed_10m", i),
                "pressure": num("surface_pressure", i), "code": code, "condition": c, "icon": ic,
            })
        })
        .collect();
    let temps: Vec<f64> = pts.iter().filter_map(|p| p["temp"].as_f64()).collect();
    let precip: f64 = pts.iter().filter_map(|p| p["precip"].as_f64()).sum();
    let summary = json!({
        "min": temps.iter().cloned().reduce(f64::min), "max": temps.iter().cloned().reduce(f64::max),
        "precip_sum": (precip * 100.0).round() / 100.0,
    });
    (pts, summary)
}

#[derive(Deserialize)]
struct HistoryQuery {
    hours: Option<u32>,
    lat: Option<f64>,
    lon: Option<f64>,
    name: Option<String>,
}

/// `GET /weather/history?hours=24[&lat&lon&name]` → `{location, units, timezone, hours, points, summary}`.
async fn h_history(State(ctx): State<Ctx>, Query(q): Query<HistoryQuery>) -> ApiResult<Json<Value>> {
    let c: WeatherConfig = ctx.module_config("weather");
    let hours = q.hours.unwrap_or(24).clamp(1, 92 * 24);
    let loc = match (q.lat, q.lon) {
        (Some(lat), Some(lon)) => {
            if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
                return Err(ApiError::bad("lat/lon out of range"));
            }
            Location { latitude: lat, longitude: lon, name: q.name.unwrap_or_default(), source: "search".into(), fetched_ms: now_ms() }
        }
        _ => location(&ctx, &c).await.map_err(ApiError::internal)?,
    };
    let imperial = c.units != "metric";
    let f: Value = async { ctx.http().get("https://api.open-meteo.com/v1/forecast").query(&history_query(loc.latitude, loc.longitude, hours, imperial)).send().await?.error_for_status()?.json().await }
        .await
        .map_err(|e: reqwest::Error| ApiError::internal(format!("weather history: {e}")))?;
    let (points, summary) = history_points(&f, hours as usize);
    Ok(Json(json!({
        "location": loc,
        "units": if imperial { json!({"temp": "°F", "wind": "mph", "precip": "in", "system": "imperial"}) } else { json!({"temp": "°C", "wind": "km/h", "precip": "mm", "system": "metric"}) },
        "timezone": f["timezone"], "hours": hours, "points": points, "summary": summary,
    })))
}

// ---- notifications

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct NotifyPrefs {
    /// Push official alerts (NWS, US only) at or above `min_severity`.
    pub alerts: bool,
    /// `minor` | `moderate` | `severe` | `extreme`
    pub min_severity: String,
    /// Push "rain in ~N min" when the next hour turns wet while it's dry now.
    pub rain_soon: bool,
}

impl Default for NotifyPrefs {
    fn default() -> Self {
        Self { alerts: true, min_severity: "moderate".into(), rain_soon: false }
    }
}

#[derive(Default)]
struct NotifyState {
    alerts_seen: std::collections::HashMap<String, i64>,
    rain_sent_ms: i64,
}

static NOTIFY: parking_lot::Mutex<Option<NotifyState>> = parking_lot::Mutex::new(None);

fn notify_file(ctx: &Ctx) -> std::path::PathBuf {
    ctx.paths().sub("extras").join("weather_notify.json")
}

fn notify_prefs(ctx: &Ctx) -> NotifyPrefs {
    std::fs::read_to_string(notify_file(ctx)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

/// Minutes until the first wet minute when it's dry now (`precip_rate` > 0), else None.
pub fn rain_starts_in(minutely: &Value) -> Option<usize> {
    let m = minutely.as_array()?;
    let wet = |v: &Value| v["precip_rate"].as_f64().unwrap_or(0.0) > 0.0;
    if m.first().is_none_or(wet) {
        return None;
    }
    m.iter().position(wet)
}

/// Alerts to push now: active, at/above `min`, not pushed before (pure).
pub fn alerts_to_push<'a>(alerts: &'a Value, min: &str, seen: &std::collections::HashMap<String, i64>) -> Vec<&'a Value> {
    alerts
        .as_array()
        .map(|a| a.iter().filter(|a| severity_rank(a["severity"].as_str().unwrap_or("")) >= severity_rank(min) && a["id"].as_str().is_some_and(|id| !seen.contains_key(id))).collect())
        .unwrap_or_default()
}

fn notify_tick(ctx: &Ctx, v: &Value) {
    let p = notify_prefs(ctx);
    let now = now_ms();
    let mut g = NOTIFY.lock();
    let first = g.is_none();
    let st = g.get_or_insert_with(NotifyState::default);
    st.alerts_seen.retain(|_, t| *t > now);
    let fresh: Vec<Value> = alerts_to_push(&v["alerts"], &p.min_severity, &st.alerts_seen).into_iter().cloned().collect();
    for a in fresh {
        st.alerts_seen.insert(a["id"].as_str().unwrap_or("").to_string(), a["ends_ms"].as_i64().unwrap_or(now + 86_400_000));
        // alerts already active when the agent starts were seen before; don't re-push them
        if p.alerts && !first {
            let level = if severity_rank(a["severity"].as_str().unwrap_or("")) >= 2 { "warning" } else { "info" };
            ctx.hub().emit("alert", json!({"level": level, "title": a["headline"], "body": a["event"], "source": "weather"}));
        }
    }
    if p.rain_soon && now - st.rain_sent_ms > 3 * 3_600_000 {
        if let Some(min) = rain_starts_in(&v["minutely"]) {
            st.rain_sent_ms = now;
            let place = v["location"]["name"].as_str().filter(|s| !s.is_empty()).map(|n| format!(" in {n}")).unwrap_or_default();
            ctx.hub().emit("alert", json!({"level": "info", "title": format!("Rain{place} in about {} min", min.max(1)), "body": "From the 15-minute forecast", "source": "weather"}));
        }
    }
}

/// `GET /weather/notify` → `NotifyPrefs`.
async fn h_notify_get(State(ctx): State<Ctx>) -> Json<NotifyPrefs> {
    Json(notify_prefs(&ctx))
}

/// `PUT /weather/notify` (partial) → `NotifyPrefs`.
async fn h_notify_put(State(ctx): State<Ctx>, Json(b): Json<Value>) -> ApiResult<Json<NotifyPrefs>> {
    let mut cur = serde_json::to_value(notify_prefs(&ctx)).map_err(ApiError::internal)?;
    crate::steps::merge(&mut cur, &b);
    let p: NotifyPrefs = serde_json::from_value(cur).map_err(|e| ApiError::bad(format!("bad notify settings: {e}")))?;
    if !["minor", "moderate", "severe", "extreme"].contains(&p.min_severity.as_str()) {
        return Err(ApiError::bad("min_severity must be minor, moderate, severe or extreme"));
    }
    crate::steps::save_json(&notify_file(&ctx), &p).map_err(ApiError::internal)?;
    Ok(Json(p))
}

pub fn start(ctx: &Ctx) {
    let c: WeatherConfig = ctx.module_config("weather");
    ctx.set_cap("weather", c.enabled);
    ctx.set_cap("weather_history", c.enabled);
    ctx.set_cap("weather_notify", c.enabled);
    if !c.enabled {
        return;
    }
    ctx.actions().register(spec("weather.refresh", "Refresh the weather forecast"), |ctx, _| async move {
        let v = refresh(&ctx).await?;
        Ok(json!({"location": v["location"]["name"], "current": v["current"], "today": v["today"], "aqi": v["aqi"]}))
    });
    let ctx = ctx.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        loop {
            let ok = refresh(&ctx).await.is_ok();
            let mins = ctx.module_config::<WeatherConfig>("weather").interval_min.max(5);
            // retry sooner after a failure (network not up yet after boot, etc.)
            tokio::time::sleep(Duration::from_secs(if ok { mins * 60 } else { 120 })).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn loc() -> Location {
        Location { latitude: -33.87, longitude: 151.21, name: "Sydney".into(), source: "ip".into(), fetched_ms: 0 }
    }

    fn forecast() -> Value {
        let base = wall_ms("2026-12-09T19:00").unwrap();
        let times: Vec<String> = (0..72).map(|i| wall_iso(base + i * 3_600_000)).collect();
        let temps: Vec<f64> = (0..72).map(|i| i as f64).collect();
        json!({
            "utc_offset_seconds": 39600, "timezone": "Australia/Sydney",
            "current": {"time": "2026-12-10T19:00", "temperature_2m": 22.3, "weather_code": 61, "is_day": 1},
            "hourly": {"time": times, "temperature_2m": temps, "weather_code": vec![3; 72]},
            "daily": {"time": ["2026-12-10", "2026-12-11"], "weather_code": [61, 0], "temperature_2m_max": [25, 27], "temperature_2m_min": [18, 19]},
            "minutely_15": {
                "time": ["2026-12-10T18:45", "2026-12-10T19:00", "2026-12-10T19:15", "2026-12-10T19:30", "2026-12-10T19:45", "2026-12-10T20:00", "2026-12-10T20:15"],
                "precipitation": [0.0, 0.0, 0.5, 0.0, 1.0, 0.0, 0.0]
            }
        })
    }

    #[test]
    fn payload() {
        // 19:03:30 Sydney wall time (UTC+11)
        let now = wall_ms("2026-12-10T08:03").unwrap() + 30_000;
        let v = build(&forecast(), None, &loc(), false, vec![], now);
        assert_eq!(v["timezone"], "Australia/Sydney");
        assert_eq!(v["hourly"][0]["time"], "2026-12-10T19:00");
        assert_eq!(v["hourly"].as_array().unwrap().len(), 24);
        let past = v["past_hourly"].as_array().unwrap();
        assert_eq!(past.len(), 24);
        assert_eq!(past[0], json!({"time": "2026-12-09T19:00", "temp": 0.0, "pressure": null}));
        let later = v["later_hourly"].as_array().unwrap();
        assert_eq!(later.len(), 24);
        assert_eq!(later[0]["time"], "2026-12-11T19:00");
        assert_eq!(past[23]["time"], "2026-12-10T18:00");
        let m = v["minutely"].as_array().unwrap();
        assert_eq!(m.len(), 60);
        assert_eq!(m[0], json!({"time": "2026-12-10T19:03", "precip_rate": 2.0}));
        assert_eq!(m[12]["precip_rate"], 0.0); // 19:15 belongs to the step ending 19:30
        assert_eq!(m[27]["precip_rate"], 4.0); // 19:30
        assert_eq!(m[59]["time"], "2026-12-10T20:02");
        assert_eq!(v["alerts"], json!([]));
        assert_eq!(v["today"]["condition"], "Light rain");
        // no 15-minute block → null
        let mut f = forecast();
        f.as_object_mut().unwrap().remove("minutely_15");
        assert!(build(&f, None, &loc(), true, vec![], now)["minutely"].is_null());
    }

    #[test]
    fn history_and_notify() {
        let (pts, sum) = history_points(&forecast(), 3);
        let times: Vec<&str> = pts.iter().map(|p| p["time"].as_str().unwrap()).collect();
        assert_eq!(times, ["2026-12-10T17:00", "2026-12-10T18:00", "2026-12-10T19:00"]);
        assert_eq!(sum["min"], 22.0);
        assert_eq!(sum["max"], 24.0);
        assert_eq!(pts[2]["condition"], "Overcast");
        assert_eq!(history_query(1.0, 2.0, 49, false).iter().find(|q| q.0 == "past_days").unwrap().1, "3");
        // rain soon: dry now, wet at minute 2; wet now → None
        assert_eq!(rain_starts_in(&json!([{"precip_rate": 0.0}, {"precip_rate": 0.0}, {"precip_rate": 0.4}])), Some(2));
        assert_eq!(rain_starts_in(&json!([{"precip_rate": 1.0}, {"precip_rate": 0.0}])), None);
        assert_eq!(rain_starts_in(&json!([{"precip_rate": 0.0}])), None);
        assert_eq!(rain_starts_in(&Value::Null), None);
        let alerts = json!([{"id": "a", "severity": "severe"}, {"id": "b", "severity": "minor"}, {"id": "c", "severity": "moderate"}]);
        let mut seen = std::collections::HashMap::new();
        seen.insert("c".to_string(), 0);
        let ids: Vec<&str> = alerts_to_push(&alerts, "moderate", &seen).iter().map(|a| a["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["a"]);
        assert_eq!(alerts_to_push(&alerts, "minor", &Default::default()).len(), 3);
    }

    #[test]
    fn nws_alerts() {
        let v = json!({"features": [
            {"id": "https://api.weather.gov/alerts/a", "properties": {"id": "a", "event": "Dense Fog Advisory", "severity": "Moderate",
                "headline": "Dense Fog Advisory until 10AM", "description": "* WHAT...Fog.\n", "instruction": "Slow down.",
                "onset": "2026-12-09T23:53:00-08:00", "effective": "2026-12-09T23:53:00-08:00", "ends": null, "expires": "2026-12-10T10:00:00-08:00", "senderName": "NWS San Francisco CA"}},
            {"id": "b", "properties": {"id": "b", "event": "Winter Storm Warning", "severity": "Severe", "headline": null, "description": "Snow.",
                "instruction": null, "onset": "2026-12-10T04:00:00-08:00", "ends": "2026-12-11T04:00:00-08:00", "senderName": "NWS Reno NV"}},
            {"id": "c", "properties": {"id": "c", "event": "Old", "severity": "Extreme", "onset": "2026-12-08T04:00:00-08:00", "ends": "2026-12-09T04:00:00-08:00"}},
            {"id": "d", "properties": {"id": "d", "event": "Rip Current Statement", "severity": "Unknown", "effective": "2026-12-10T03:00:00-05:00", "expires": "2026-12-11T03:00:00-05:00"}}
        ]});
        let now = rfc3339_ms(&json!("2026-12-10T08:00:00Z")).unwrap();
        let a = parse_nws(&v, now, "https://example/page");
        let ids: Vec<&str> = a.iter().map(|x| x["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["b", "a", "d"]); // severe, moderate, minor; expired dropped
        assert_eq!(a[0]["headline"], "Winter Storm Warning");
        assert!(a[0].get("instruction").is_none());
        assert_eq!(a[1]["instruction"], "Slow down.");
        assert_eq!(a[1]["description"], "* WHAT...Fog.");
        assert_eq!(a[1]["ends_ms"], rfc3339_ms(&json!("2026-12-10T18:00:00Z")).unwrap());
        assert_eq!(a[2]["severity"], "minor");
        assert_eq!(a[2]["sender"], "National Weather Service");
        assert!(in_us(37.77, -122.42) && in_us(61.2, -149.9) && in_us(21.3, -157.8));
        assert!(!in_us(-33.87, 151.21) && !in_us(51.5, -0.13) && !in_us(45.5, -73.0 + 20.0));
    }

    #[test]
    fn geocode() {
        let v = json!({"results": [
            {"name": "Sydney", "latitude": -33.86785, "longitude": 151.20732, "country": "Australia", "admin1": "New South Wales"},
            {"name": "Sydney", "latitude": 46.1351, "longitude": -60.1831, "country": "Canada", "admin1": ""},
            {"name": "Broken"}
        ]});
        assert_eq!(parse_geocode(&v), vec![
            json!({"name": "Sydney", "admin": "New South Wales", "country": "Australia", "latitude": -33.86785, "longitude": 151.20732}),
            json!({"name": "Sydney", "country": "Canada", "latitude": 46.1351, "longitude": -60.1831}),
        ]);
        assert!(parse_geocode(&json!({"generationtime_ms": 0.1})).is_empty());
    }
}
