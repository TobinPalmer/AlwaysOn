//! Small shared helpers.
use ao_core::ApiError;
use serde::de::DeserializeOwned;
use serde_json::Value;

/// Deserialize action / request args, mapping errors to `400`.
pub fn args<T: DeserializeOwned>(v: Value) -> Result<T, ApiError> {
    let v = if v.is_null() { Value::Object(Default::default()) } else { v };
    serde_json::from_value(v).map_err(|e| ApiError::bad(format!("invalid arguments: {e}")))
}

/// Round to `d` decimals (keeps JSON payloads small).
pub fn round(x: f64, d: i32) -> f64 {
    let m = 10f64.powi(d);
    (x * m).round() / m
}

pub fn round32(x: f32, d: i32) -> f64 {
    round(x as f64, d)
}

/// Run a blocking closure on the blocking pool, turning panics/cancellation into `ApiError`.
pub async fn blocking<T, F>(f: F) -> Result<T, ApiError>
where
    F: FnOnce() -> Result<T, ApiError> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(f).await.map_err(|e| ApiError::internal(format!("task failed: {e}")))?
}

/// Unix seconds → ms.
pub fn secs_to_ms(s: u64) -> i64 {
    (s as i64).saturating_mul(1000)
}
