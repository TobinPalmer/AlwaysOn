//! Weather via Open-Meteo (forecast + air quality). Location from config or IP geolocation.
use ao_core::actions::spec;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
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

pub async fn fetch(ctx: &Ctx) -> anyhow::Result<Value> {
    let c: WeatherConfig = ctx.module_config("weather");
    let loc = location(ctx, &c).await?;
    let imperial = c.units != "metric";
    let mut q: Vec<(&str, String)> = vec![
        ("latitude", loc.latitude.to_string()),
        ("longitude", loc.longitude.to_string()),
        ("current", "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m,surface_pressure,visibility,uv_index,is_day".into()),
        ("hourly", "temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m,relative_humidity_2m,uv_index,is_day".into()),
        ("daily", "weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max,precipitation_sum,uv_index_max,wind_speed_10m_max".into()),
        ("timezone", "auto".into()),
        ("forecast_days", "10".into()),
    ];
    if imperial {
        q.push(("temperature_unit", "fahrenheit".into()));
        q.push(("wind_speed_unit", "mph".into()));
        q.push(("precipitation_unit", "inch".into()));
    }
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

    // hourly: next 24 h starting at the current hour
    let times = col(&f, "hourly", "time");
    let now_s = cur["time"].as_str().unwrap_or("");
    let start = times.iter().position(|t| t.as_str().map(|t| t[..13.min(t.len())] >= now_s[..13.min(now_s.len())]).unwrap_or(false)).unwrap_or(0);
    let hourly: Vec<Value> = (start..(start + 24).min(times.len()))
        .map(|i| {
            let code = col(&f, "hourly", "weather_code").get(i).and_then(|v| v.as_i64()).unwrap_or(-1);
            let day = col(&f, "hourly", "is_day").get(i).and_then(|v| v.as_i64()).unwrap_or(1) == 1;
            let (c, ic) = describe(code, day);
            json!({
                "time": times[i], "temp": col(&f, "hourly", "temperature_2m").get(i), "feels_like": col(&f, "hourly", "apparent_temperature").get(i),
                "precip_prob": col(&f, "hourly", "precipitation_probability").get(i), "precip": col(&f, "hourly", "precipitation").get(i),
                "code": code, "condition": c, "icon": ic, "wind": col(&f, "hourly", "wind_speed_10m").get(i),
                "humidity": col(&f, "hourly", "relative_humidity_2m").get(i), "uv": col(&f, "hourly", "uv_index").get(i),
            })
        })
        .collect();
    let days = col(&f, "daily", "time");
    let daily: Vec<Value> = (0..days.len())
        .map(|i| {
            let code = col(&f, "daily", "weather_code").get(i).and_then(|v| v.as_i64()).unwrap_or(-1);
            let (c, ic) = describe(code, true);
            json!({
                "date": days[i], "code": code, "condition": c, "icon": ic,
                "max": col(&f, "daily", "temperature_2m_max").get(i), "min": col(&f, "daily", "temperature_2m_min").get(i),
                "sunrise": col(&f, "daily", "sunrise").get(i), "sunset": col(&f, "daily", "sunset").get(i),
                "precip_prob": col(&f, "daily", "precipitation_probability_max").get(i), "precip_sum": col(&f, "daily", "precipitation_sum").get(i),
                "uv_max": col(&f, "daily", "uv_index_max").get(i), "wind_max": col(&f, "daily", "wind_speed_10m_max").get(i),
            })
        })
        .collect();
    let aqi = aq.as_ref().map(|a| {
        let c = &a["current"];
        json!({
            "us_aqi": c["us_aqi"], "category": c["us_aqi"].as_f64().map(aqi_category), "pm2_5": c["pm2_5"], "pm10": c["pm10"],
            "ozone": c["ozone"], "no2": c["nitrogen_dioxide"],
        })
    });
    Ok(json!({
        "location": loc,
        "units": if imperial { json!({"temp": "°F", "wind": "mph", "precip": "in", "system": "imperial"}) } else { json!({"temp": "°C", "wind": "km/h", "precip": "mm", "system": "metric"}) },
        "timezone": f["timezone"],
        "current": current,
        "today": daily.first(),
        "hourly": hourly,
        "daily": daily,
        "aqi": aqi,
        "updated_ms": now_ms(),
    }))
}

async fn refresh(ctx: &Ctx) -> ApiResult<Value> {
    match fetch(ctx).await {
        Ok(v) => {
            ctx.hub().publish("weather", &v);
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
    axum::Router::new().route("/weather", get(h_get)).route("/weather/refresh", post(h_refresh))
}

async fn h_get(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    if let Some(v) = ctx.hub().latest("weather") {
        if v.get("current").is_some() {
            return Ok(Json((*v).clone()));
        }
    }
    Ok(Json(refresh(&ctx).await?))
}

async fn h_refresh(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    // force a new IP lookup too
    let _ = std::fs::remove_file(cache_file(&ctx));
    Ok(Json(refresh(&ctx).await?))
}

pub fn start(ctx: &Ctx) {
    let c: WeatherConfig = ctx.module_config("weather");
    ctx.set_cap("weather", c.enabled);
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
