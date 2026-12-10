//! App icons for the process list: `GET /processes/icons?names=a.exe,b.exe` →
//! `{icons: {"a.exe": "data:image/png;base64,…" | null}}` (what the phone client uses, one
//! batched call per screen) and `GET /processes/icon?exe=<full path>` → `image/png`.
//!
//! Icons are extracted from the exe on Windows (`platform::exe_icon_png`) and cached in memory
//! per exe path (including misses). Other OSes: 501.
use std::collections::HashMap;
use std::sync::Arc;

use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::Query;
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Json;
use base64::Engine;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::platform;
use crate::telemetry::with_sys;
use crate::util::blocking;

/// Edge length of extracted icons, px (crisp at 2–3× on a phone row).
const SIZE: u32 = 48;
const MAX_NAMES: usize = 64;
const MAX_CACHE: usize = 1024;

/// exe path (lower-case) → PNG bytes (`None` = no icon; cached too so we don't retry).
type IconCache = HashMap<String, Option<Arc<Vec<u8>>>>;
static CACHE: Lazy<Mutex<IconCache>> = Lazy::new(|| Mutex::new(HashMap::new()));

/// `names` query → normalised, de-duplicated exe names (lower-case, at most [`MAX_NAMES`]).
pub fn parse_names(q: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for n in q.split(',').map(|n| n.trim().to_ascii_lowercase()).filter(|n| !n.is_empty() && !n.contains(['/', '\\'])) {
        if !out.contains(&n) {
            out.push(n);
        }
        if out.len() >= MAX_NAMES {
            break;
        }
    }
    out
}

/// Does process name `pname` match the requested `name` (`chrome` matches `chrome.exe`)?
pub fn name_matches(pname: &str, name: &str) -> bool {
    let p = pname.to_ascii_lowercase();
    p == name || p.strip_suffix(".exe") == Some(name) || name.strip_suffix(".exe") == Some(p.as_str())
}

fn data_url(png: &[u8]) -> String {
    format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png))
}

/// Icon PNG for an exe path (cached).
async fn icon_for(path: String) -> ApiResult<Option<Arc<Vec<u8>>>> {
    let key = path.to_ascii_lowercase();
    if let Some(hit) = CACHE.lock().get(&key) {
        return Ok(hit.clone());
    }
    let png = blocking(move || Ok(platform::exe_icon_png(&path, SIZE))).await?.map(Arc::new);
    let mut c = CACHE.lock();
    if c.len() >= MAX_CACHE {
        c.clear();
    }
    c.insert(key, png.clone());
    Ok(png)
}

#[derive(Deserialize)]
struct NamesQ {
    #[serde(default)]
    names: String,
}

async fn icons_get(Query(q): Query<NamesQ>) -> ApiResult<Json<Value>> {
    if !cfg!(windows) {
        return Err(ApiError::unsupported("app icons"));
    }
    let names = parse_names(&q.names);
    let paths: Vec<(String, Option<String>)> = with_sys(|s| {
        names
            .iter()
            .map(|n| {
                let exe = s
                    .sys
                    .processes()
                    .values()
                    .filter(|p| name_matches(&p.name().to_string_lossy(), n))
                    .find_map(|p| p.exe().map(|e| e.display().to_string()).filter(|e| !e.is_empty()));
                (n.clone(), exe)
            })
            .collect()
    })?;
    let mut icons = serde_json::Map::new();
    for (n, exe) in paths {
        let v = match exe {
            Some(e) => icon_for(e).await?.map(|png| Value::String(data_url(&png))).unwrap_or(Value::Null),
            None => Value::Null,
        };
        icons.insert(n, v);
    }
    Ok(Json(json!({ "icons": icons })))
}

#[derive(Deserialize)]
struct ExeQ {
    exe: String,
}

async fn icon_get(Query(q): Query<ExeQ>) -> ApiResult<Response> {
    if !cfg!(windows) {
        return Err(ApiError::unsupported("app icons"));
    }
    let exe = q.exe.trim().to_string();
    if exe.is_empty() || !std::path::Path::new(&exe).is_file() {
        return Err(ApiError::NotFound(format!("file {exe}")));
    }
    match icon_for(exe.clone()).await? {
        Some(png) => Ok(([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "private, max-age=86400")], png.as_ref().clone()).into_response()),
        None => Err(ApiError::NotFound(format!("no icon in {exe}"))),
    }
}

pub fn router() -> ModRouter {
    axum::Router::new().route("/processes/icons", get(icons_get)).route("/processes/icon", get(icon_get))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("process_icons", cfg!(windows));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(parse_names(" Chrome.exe, code.exe,,chrome.exe , ..\\x.exe"), vec!["chrome.exe", "code.exe"]);
        assert_eq!(parse_names(&vec!["a"; 100].iter().enumerate().map(|(i, _)| format!("p{i}")).collect::<Vec<_>>().join(",")).len(), MAX_NAMES);
        assert!(name_matches("Chrome.exe", "chrome.exe"));
        assert!(name_matches("chrome.exe", "chrome"));
        assert!(name_matches("bash", "bash.exe"));
        assert!(!name_matches("chromium.exe", "chrome.exe"));
        assert_eq!(data_url(&[1, 2, 3]), "data:image/png;base64,AQID");
    }
}
