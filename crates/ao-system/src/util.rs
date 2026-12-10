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

/// Now, ms epoch.
pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Local wall-clock time for messages, e.g. "Tue 07:30".
pub fn fmt_local(ms: i64) -> String {
    use chrono::TimeZone;
    match chrono::Local.timestamp_millis_opt(ms) {
        chrono::LocalResult::Single(t) | chrono::LocalResult::Ambiguous(t, _) => t.format("%a %H:%M").to_string(),
        chrono::LocalResult::None => ms.to_string(),
    }
}

/// Bytes from a tool's output file → text (UTF-16 LE/BE with BOM, or UTF-8 with/without BOM).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn decode_text(b: &[u8]) -> String {
    let utf16 = |le: bool| {
        let u: Vec<u16> =
            b[2..].chunks_exact(2).map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) }).collect();
        String::from_utf16_lossy(&u)
    };
    match b {
        [0xFF, 0xFE, ..] => utf16(true),
        [0xFE, 0xFF, ..] => utf16(false),
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        _ => String::from_utf8_lossy(b).into_owned(),
    }
}

/// Read a JSON state file (missing / corrupt → `None`).
pub fn load_json<T: DeserializeOwned>(path: &std::path::Path) -> Option<T> {
    std::fs::read(path).ok().and_then(|d| serde_json::from_slice(&d).ok())
}

/// Write a JSON state file atomically (tmp + rename). Errors are logged, not returned.
pub fn save_json<T: serde::Serialize>(path: &std::path::Path, v: &T) {
    let Ok(d) = serde_json::to_vec(v) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = path.with_extension("tmp");
    if let Err(e) = std::fs::write(&tmp, d).and_then(|_| std::fs::rename(&tmp, path)) {
        tracing::warn!("saving {}: {e}", path.display());
    }
}
