//! `/files/restore`, `/files/move`, `/files/copy`, `/files/share` (501) and `/files/preview`.

use std::collections::VecDeque;
use std::path::{Component, Path, PathBuf};

use ao_core::{ApiError, ApiResult, Ctx};
use axum::extract::{Query, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Json;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{guard_important, make_thumb, path_str, resolve, stat, to_ms, unique_path, Entry, THUMB_MAX_FILE};
use crate::platform;
use crate::util::blocking;

fn display_name(p: &Path) -> String {
    p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| path_str(p))
}

/// "X" for one item, "N items" otherwise (timeline titles).
fn what(names: &[String]) -> String {
    match names {
        [one] => one.clone(),
        _ => format!("{} items", names.len()),
    }
}

// ───────────────────────────── restore ─────────────────────────────

#[derive(Deserialize)]
struct PathsBody {
    paths: Vec<String>,
}

/// Original locations of trashed items no longer exist, so they can't be canonicalized: accept only
/// absolute paths without `..`/NUL (same rules as `resolve`, minus the existence check).
fn original_path(p: &str) -> Result<PathBuf, ApiError> {
    let p = p.trim();
    if p.is_empty() || p.contains('\0') {
        return Err(ApiError::bad("invalid path"));
    }
    let path = PathBuf::from(p);
    if !path.is_absolute() {
        return Err(ApiError::bad("absolute path required"));
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(ApiError::bad("'..' is not allowed in paths"));
    }
    Ok(path)
}

/// Comparison key for original paths (case-insensitive and separator-agnostic on Windows).
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn path_key(p: &Path) -> String {
    let s = path_str(p);
    let s = s.trim_end_matches(['/', '\\']);
    if cfg!(windows) {
        s.replace('/', "\\").to_lowercase()
    } else {
        s.to_string()
    }
}

/// For each wanted key, the index of the most recently deleted candidate with that key.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn pick_newest(wanted: &[String], candidates: &[(String, i64)]) -> Vec<usize> {
    let mut out = Vec::new();
    for w in wanted {
        let best = candidates.iter().enumerate().filter(|(_, (k, _))| k == w).max_by_key(|(_, (_, t))| *t).map(|(i, _)| i);
        if let Some(i) = best {
            if !out.contains(&i) {
                out.push(i);
            }
        }
    }
    out
}

/// Run a `trash` crate call on a brand-new OS thread. On Windows it initializes COM as STA and
/// panics if the thread already has another apartment (e.g. a tokio blocking thread that ran
/// MTA COM code elsewhere), so it must never run on a pooled thread. A panic becomes a 500.
pub(crate) fn on_fresh_thread<T: Send + 'static>(f: impl FnOnce() -> Result<T, ApiError> + Send + 'static) -> Result<T, ApiError> {
    std::thread::Builder::new()
        .name("ao-trash".into())
        .spawn(f)
        .map_err(|e| ApiError::internal(format!("cannot start worker thread: {e}")))?
        .join()
        .map_err(|_| ApiError::internal("the recycle bin call crashed"))?
}

#[cfg(any(windows, all(unix, not(target_os = "macos"))))]
fn restore_blocking(wanted: Vec<PathBuf>) -> Result<Vec<PathBuf>, ApiError> {
    use trash::os_limited;
    let keys: Vec<String> = wanted.iter().map(|p| path_key(p)).collect();
    let items = os_limited::list().map_err(|e| ApiError::internal(format!("cannot read the recycle bin: {e}")))?;
    let cands: Vec<(String, i64)> = items.iter().map(|i| (path_key(&i.original_path()), i.time_deleted)).collect();
    let picked = pick_newest(&keys, &cands);
    if picked.is_empty() {
        return Err(ApiError::NotFound("Those items are no longer in the Recycle Bin".into()));
    }
    let chosen: Vec<trash::TrashItem> = picked.into_iter().map(|i| items[i].clone()).collect();
    let restored: Vec<PathBuf> = chosen.iter().map(|i| i.original_path()).collect();
    os_limited::restore_all(chosen).map_err(|e| match e {
        trash::Error::RestoreCollision { path, .. } => {
            ApiError::Conflict(format!("{} already exists; rename or move it first", path.display()))
        }
        e => ApiError::internal(format!("restore failed: {e}")),
    })?;
    Ok(restored)
}

#[cfg(not(any(windows, all(unix, not(target_os = "macos")))))]
fn restore_blocking(_wanted: Vec<PathBuf>) -> Result<Vec<PathBuf>, ApiError> {
    Err(ApiError::unsupported("restoring from the Trash (macOS has no public API for it; use Finder's Put Back)"))
}

pub async fn restore(ctx: &Ctx, paths: Vec<String>) -> Result<Value, ApiError> {
    if paths.is_empty() {
        return Err(ApiError::bad("paths is empty"));
    }
    if paths.len() > 1000 {
        return Err(ApiError::bad("too many paths (max 1000)"));
    }
    let wanted = paths.iter().map(|p| original_path(p)).collect::<Result<Vec<_>, _>>()?;
    let entries: Vec<Entry> = blocking(move || Ok(on_fresh_thread(move || restore_blocking(wanted))?.iter().map(|p| stat(p)).collect())).await?;
    let names: Vec<String> = entries.iter().map(|e| e.name.clone()).collect();
    ctx.timeline().info("files", format!("Restored {} from the recycle bin", what(&names)));
    Ok(json!({ "ok": true, "restored": entries.len(), "entries": entries }))
}

async fn post_restore(State(ctx): State<Ctx>, Json(b): Json<PathsBody>) -> ApiResult<Json<Value>> {
    Ok(Json(restore(&ctx, b.paths).await?))
}

// ───────────────────────────── move / copy ─────────────────────────────

#[derive(Deserialize)]
pub(super) struct TransferBody {
    paths: Vec<String>,
    dest: String,
}

/// `dest` is `src` itself or lies inside it (both canonical).
fn inside(dest: &Path, src: &Path) -> bool {
    dest.starts_with(src)
}

/// `rename` failed because source and destination are on different volumes.
fn cross_device(e: &std::io::Error) -> bool {
    // ERROR_NOT_SAME_DEVICE / EXDEV
    e.raw_os_error() == Some(if cfg!(windows) { 17 } else { 18 })
}

/// Recursive copy that never follows symlinks/junctions (they're skipped: recreating them needs
/// privileges on Windows and could loop). Returns the number of skipped links.
fn copy_tree(src: &Path, dst: &Path) -> std::io::Result<usize> {
    let md = std::fs::symlink_metadata(src)?;
    if md.file_type().is_symlink() {
        return Ok(1);
    }
    if md.is_file() {
        std::fs::copy(src, dst)?;
        return Ok(0);
    }
    std::fs::create_dir(dst)?;
    let mut skipped = 0;
    for e in std::fs::read_dir(src)? {
        let e = e?;
        skipped += copy_tree(&e.path(), &dst.join(e.file_name()))?;
    }
    Ok(skipped)
}

fn remove_tree(p: &Path) -> std::io::Result<()> {
    if std::fs::symlink_metadata(p)?.is_dir() {
        std::fs::remove_dir_all(p)
    } else {
        std::fs::remove_file(p)
    }
}

fn transfer_one(src: &Path, dest: &Path, copy: bool) -> Result<Entry, ApiError> {
    if !copy && src.parent() == Some(dest) {
        return Ok(stat(src));
    }
    let name = src.file_name().map(|s| s.to_string_lossy().to_string()).ok_or_else(|| ApiError::bad("cannot move a root"))?;
    let target = unique_path(dest, &name);
    let fail = |e: std::io::Error| ApiError::bad(format!("{} “{name}” failed: {e}", if copy { "copying" } else { "moving" }));
    if copy {
        copy_tree(src, &target).map_err(fail)?;
    } else {
        match std::fs::rename(src, &target) {
            Ok(()) => {}
            Err(e) if cross_device(&e) => {
                // Different volume: copy, then delete the original only once the copy is complete.
                if let Err(e) = copy_tree(src, &target) {
                    let _ = remove_tree(&target);
                    return Err(fail(e));
                }
                remove_tree(src).map_err(|e| ApiError::bad(format!("copied “{name}” but could not remove the original: {e}")))?;
            }
            Err(e) => return Err(fail(e)),
        }
    }
    Ok(stat(&target))
}

pub(super) async fn transfer(ctx: &Ctx, b: TransferBody, copy: bool) -> Result<Value, ApiError> {
    let verb = if copy { "copy" } else { "move" };
    if b.paths.is_empty() {
        return Err(ApiError::bad("paths is empty"));
    }
    if b.paths.len() > 1000 {
        return Err(ApiError::bad("too many paths (max 1000)"));
    }
    let dest = resolve(&b.dest)?;
    if !dest.is_dir() {
        return Err(ApiError::bad(format!("{} is not a folder", dest.display())));
    }
    let mut srcs = Vec::new();
    for p in &b.paths {
        let src = resolve(p)?;
        if !copy {
            guard_important(&src)?;
        }
        if inside(&dest, &src) {
            return Err(ApiError::bad(format!("Can't {verb} “{}” into itself", display_name(&src))));
        }
        srcs.push(src);
    }
    let names: Vec<String> = srcs.iter().map(|s| display_name(s)).collect();
    let d2 = dest.clone();
    let out = blocking(move || srcs.iter().map(|s| transfer_one(s, &d2, copy)).collect::<Result<Vec<_>, _>>()).await?;
    ctx.timeline().info("files", format!("{} {} to {}", if copy { "Copied" } else { "Moved" }, what(&names), display_name(&dest)));
    Ok(if copy { json!({ "ok": true, "copied": out }) } else { json!({ "ok": true, "moved": out }) })
}

async fn post_move(State(ctx): State<Ctx>, Json(b): Json<TransferBody>) -> ApiResult<Json<Value>> {
    Ok(Json(transfer(&ctx, b, false).await?))
}

async fn post_copy(State(ctx): State<Ctx>, Json(b): Json<TransferBody>) -> ApiResult<Json<Value>> {
    Ok(Json(transfer(&ctx, b, true).await?))
}

// ───────────────────────────── share ─────────────────────────────

/// Every agent route sits behind the session/bearer auth layer, so ao-system can't hand out a link
/// that works without a token; a public signed-link route would have to live in the server's
/// unauthenticated routes.
async fn share() -> ApiResult<Json<Value>> {
    Err(ApiError::unsupported(
        "public share links (every agent route requires sign-in; there is no unauthenticated signed-download route yet)",
    ))
}

// ───────────────────────────── preview ─────────────────────────────

/// What `/files/preview` can render for a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PosterKind {
    /// Formats the `image` crate decodes (rendered in-process like `/files/thumb`).
    Image,
    /// HEIC/HEIF/RAW photos (need an OS codec / external converter).
    Photo,
    Pdf,
    Video,
}

pub fn poster_kind(ext: &str) -> Option<PosterKind> {
    Some(match ext.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "tif" | "tiff" => PosterKind::Image,
        "heic" | "heif" | "avif" | "dng" | "raw" | "cr2" | "cr3" | "nef" | "arw" | "orf" | "rw2" => PosterKind::Photo,
        "pdf" => PosterKind::Pdf,
        "mp4" | "mov" | "mkv" | "webm" | "m4v" | "avi" | "wmv" | "3gp" | "mts" | "m2ts" => PosterKind::Video,
        _ => return None,
    })
}

/// A rendered preview frame plus what the platform could tell about the document.
pub struct Poster {
    pub img: image::DynamicImage,
    pub page_count: Option<u32>,
    pub duration_s: Option<f64>,
}

/// `Pages:          12` line of `pdfinfo`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_pdfinfo_pages(out: &str) -> Option<u32> {
    out.lines().find_map(|l| l.strip_prefix("Pages:")).and_then(|v| v.trim().parse().ok()).filter(|n| *n > 0)
}

/// A bare number of seconds (`ffprobe … -of csv=p=0`, `mdls -raw`); `(null)`/`N/A` → None.
#[cfg_attr(windows, allow(dead_code))]
pub fn parse_seconds(out: &str) -> Option<f64> {
    out.trim().parse::<f64>().ok().filter(|s| s.is_finite() && *s > 0.0)
}

/// Scratch directory removed on drop (external converters write their output there).
#[cfg_attr(windows, allow(dead_code))]
pub struct TempDir(pub PathBuf);

#[cfg_attr(windows, allow(dead_code))]
impl TempDir {
    pub fn new() -> std::io::Result<Self> {
        let p = std::env::temp_dir().join(format!("ao-preview-{}-{}", std::process::id(), ao_core::now_ms() as u64 ^ rand_bits()));
        std::fs::create_dir_all(&p)?;
        Ok(Self(p))
    }
}

#[cfg_attr(windows, allow(dead_code))]
fn rand_bits() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u64(ao_core::now_ms() as u64);
    h.finish() & 0xffff_ffff
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Rendered {
    jpeg: bytes::Bytes,
    page_count: Option<u32>,
    duration_s: Option<f64>,
}

type PreviewKey = (PathBuf, i64, u64, u32);
type PreviewCache = VecDeque<(PreviewKey, std::sync::Arc<Rendered>)>;
static PREVIEWS: Lazy<Mutex<PreviewCache>> = Lazy::new(|| Mutex::new(VecDeque::new()));
const PREVIEW_CACHE_ENTRIES: usize = 60;

fn encode_jpeg(img: &image::DynamicImage, size: u32) -> Result<Vec<u8>, ApiError> {
    let thumb = img.thumbnail(size, size).to_rgb8();
    let mut buf = Vec::with_capacity(48 * 1024);
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 82)
        .encode_image(&thumb)
        .map_err(|e| ApiError::internal(format!("jpeg encode: {e}")))?;
    Ok(buf)
}

fn unsupported_preview(why: Option<&str>) -> Response {
    let msg = match why {
        Some(w) => format!("No preview for this type ({w})"),
        None => "No preview for this type".to_string(),
    };
    (StatusCode::UNSUPPORTED_MEDIA_TYPE, Json(json!({ "error": msg, "code": "unsupported" }))).into_response()
}

#[derive(Deserialize)]
struct PreviewQuery {
    path: String,
    size: Option<u32>,
}

async fn preview(Query(q): Query<PreviewQuery>) -> ApiResult<Response> {
    let path = resolve(&q.path)?;
    let size = q.size.unwrap_or(512).clamp(64, 1600);
    let md = tokio::fs::metadata(&path).await?;
    if !md.is_file() {
        return Ok(unsupported_preview(Some("folder")));
    }
    let ext = path.extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default();
    let Some(kind) = poster_kind(&ext) else { return Ok(unsupported_preview(None)) };
    let key: PreviewKey = (path.clone(), to_ms(md.modified()).unwrap_or(0), md.len(), size);
    let cached = PREVIEWS.lock().iter().find(|(k, _)| *k == key).map(|(_, r)| r.clone());
    let r = match cached {
        Some(r) => r,
        None => {
            let rendered = if kind == PosterKind::Image {
                if md.len() > THUMB_MAX_FILE {
                    return Ok(unsupported_preview(Some("image too large")));
                }
                let p = path.clone();
                Rendered { jpeg: blocking(move || make_thumb(&p, size)).await?.into(), page_count: None, duration_s: None }
            } else {
                let Some(poster) = platform::file_poster(&path, kind, size).await? else {
                    return Ok(unsupported_preview(Some("no thumbnail handler / converter for it on this computer")));
                };
                let (page_count, duration_s) = (poster.page_count, poster.duration_s);
                let jpeg = blocking(move || encode_jpeg(&poster.img, size)).await?;
                Rendered { jpeg: jpeg.into(), page_count, duration_s }
            };
            let r = std::sync::Arc::new(rendered);
            let mut c = PREVIEWS.lock();
            c.push_back((key, r.clone()));
            while c.len() > PREVIEW_CACHE_ENTRIES {
                c.pop_front();
            }
            r
        }
    };
    let mut resp = (
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg")),
            (header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=86400")),
        ],
        r.jpeg.clone(),
    )
        .into_response();
    let h = resp.headers_mut();
    if let Some(n) = r.page_count {
        h.insert("x-page-count", HeaderValue::from(n));
    }
    if let Some(d) = r.duration_s {
        h.insert("x-duration-s", HeaderValue::from(d.round() as u64));
    }
    Ok(resp)
}

pub(super) fn router() -> ao_core::ModRouter {
    axum::Router::new()
        .route("/files/restore", post(post_restore))
        .route("/files/move", post(post_move))
        .route("/files/copy", post(post_copy))
        .route("/files/share", post(share))
        .route("/files/preview", get(preview))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn original_paths() {
        assert!(original_path("").is_err());
        assert!(original_path("rel/x").is_err());
        assert!(original_path("/a/../b").is_err());
        #[cfg(unix)]
        assert_eq!(original_path(" /gone/file.txt ").unwrap(), PathBuf::from("/gone/file.txt"));
    }

    #[test]
    fn newest_trash_item_wins() {
        let c = vec![("/a/x".to_string(), 10), ("/a/y".to_string(), 5), ("/a/x".to_string(), 30), ("/a/x".to_string(), 20)];
        assert_eq!(pick_newest(&["/a/x".into(), "/a/z".into()], &c), vec![2]);
        assert_eq!(pick_newest(&["/a/y".into(), "/a/x".into(), "/a/y".into()], &c), vec![1, 2]);
        assert!(pick_newest(&["/nope".into()], &c).is_empty());
    }

    #[test]
    fn fresh_thread_contains_panics() {
        assert_eq!(on_fresh_thread(|| Ok(7)).unwrap(), 7);
        assert!(on_fresh_thread::<()>(|| panic!("boom")).is_err());
    }

    #[test]
    fn into_itself() {
        assert!(inside(Path::new("/a/b"), Path::new("/a/b")));
        assert!(inside(Path::new("/a/b/c"), Path::new("/a/b")));
        assert!(!inside(Path::new("/a/bc"), Path::new("/a/b")));
        assert!(!inside(Path::new("/a"), Path::new("/a/b")));
    }

    #[test]
    fn poster_kinds() {
        assert_eq!(poster_kind("HEIC"), Some(PosterKind::Photo));
        assert_eq!(poster_kind("pdf"), Some(PosterKind::Pdf));
        assert_eq!(poster_kind("mov"), Some(PosterKind::Video));
        assert_eq!(poster_kind("jpg"), Some(PosterKind::Image));
        assert_eq!(poster_kind("docx"), None);
        assert_eq!(poster_kind(""), None);
    }

    #[test]
    fn tool_output_parsers() {
        assert_eq!(parse_pdfinfo_pages("Title:    x\nPages:          12\nEncrypted: no\n"), Some(12));
        assert_eq!(parse_pdfinfo_pages("Title: x\n"), None);
        assert_eq!(parse_seconds("123.456000\n"), Some(123.456));
        assert_eq!(parse_seconds("N/A"), None);
        assert_eq!(parse_seconds("(null)"), None);
        assert_eq!(parse_seconds("0"), None);
    }

    #[test]
    fn copy_move_roundtrip() {
        let root = std::env::temp_dir().join(format!("ao-files-ops-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (a, b) = (root.join("a"), root.join("b"));
        std::fs::create_dir_all(a.join("sub")).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("sub/f.txt"), b"hi").unwrap();
        std::fs::write(b.join("sub"), b"clash").unwrap();
        let e = transfer_one(&a.join("sub"), &b, true).unwrap();
        assert_eq!(e.name, "sub (1)");
        assert_eq!(std::fs::read(b.join("sub (1)/f.txt")).unwrap(), b"hi");
        assert!(a.join("sub/f.txt").exists());
        let e = transfer_one(&a.join("sub"), &b, false).unwrap();
        assert_eq!(e.name, "sub (2)");
        assert!(!a.join("sub").exists());
        // moving into its own parent is a no-op
        let e = transfer_one(&b.join("sub (2)"), &b, false).unwrap();
        assert_eq!(e.name, "sub (2)");
        std::fs::remove_dir_all(&root).unwrap();
    }
}
