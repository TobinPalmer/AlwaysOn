//! Serves the built PWA (`web/dist`) embedded into the binary, with SPA fallback.
//! Hashed assets under `/assets/` are cached forever; everything else revalidates.

use axum::http::{header, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "../../web/dist"]
struct Assets;

/// The version of the bundled PWA, shared with the agent's health and info endpoints.
pub fn build_version() -> String {
    Assets::get("build-version.txt")
        .and_then(|file| String::from_utf8(file.data.into_owned()).ok())
        .filter(|version| !version.trim().is_empty())
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string())
}

pub async fn static_handler(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    match Assets::get(path) {
        Some(file) => respond(path, file),
        None if path.starts_with("api/") => StatusCode::NOT_FOUND.into_response(),
        None if path.contains('.') && !path.ends_with(".html") => StatusCode::NOT_FOUND.into_response(),
        None => match Assets::get("index.html") {
            Some(f) => respond("index.html", f),
            None => StatusCode::NOT_FOUND.into_response(),
        },
    }
}

fn respond(path: &str, file: rust_embed::EmbeddedFile) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else if path == "sw.js" || path == "build-version.txt" || path.ends_with(".html") || path.ends_with(".webmanifest") {
        "no-cache"
    } else {
        "public, max-age=3600"
    };
    let etag = format!("\"{}\"", hex::encode(&file.metadata.sha256_hash()[..8]));
    (
        [
            (header::CONTENT_TYPE, mime.as_ref().to_string()),
            (header::CACHE_CONTROL, cache.to_string()),
            (header::ETAG, etag),
        ],
        file.data,
    )
        .into_response()
}
