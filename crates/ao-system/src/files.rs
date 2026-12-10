//! File browser: roots, listing, streamed download (with Range), multipart upload, mkdir,
//! delete (recycle bin by default), rename, open on the PC and image thumbnails.
use std::collections::VecDeque;
use std::io::SeekFrom;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ao_core::actions::spec;
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Multipart, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Json;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

use crate::platform::{self, FileRoot};
use crate::util::{args, blocking};

mod ops;
mod scan;
#[cfg(all(unix, not(target_os = "macos")))]
pub use ops::parse_pdfinfo_pages;
pub use ops::{Poster, PosterKind};
#[cfg(not(windows))]
pub use ops::{parse_seconds, TempDir};

const THUMB_MAX_FILE: u64 = 64 * 1024 * 1024;
const THUMB_CACHE_ENTRIES: usize = 300;
const THUMB_CACHE_BYTES: usize = 24 * 1024 * 1024;

// ───────────────────────────── path safety ─────────────────────────────

/// Accept only absolute paths without `..`/NUL, then canonicalize (resolves symlinks, fixes case
/// on Windows, and keeps UNC paths like `\\wsl.localhost\…` in their plain form via dunce).
pub fn resolve(p: &str) -> Result<PathBuf, ApiError> {
    let p = p.trim();
    if p.is_empty() {
        return Err(ApiError::bad("path is required"));
    }
    if p.contains('\0') {
        return Err(ApiError::bad("invalid path"));
    }
    let path = PathBuf::from(p);
    if !path.is_absolute() {
        return Err(ApiError::bad("absolute path required"));
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(ApiError::bad("'..' is not allowed in paths"));
    }
    dunce::canonicalize(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => ApiError::NotFound(p.to_string()),
        std::io::ErrorKind::PermissionDenied => ApiError::bad(format!("access denied: {p}")),
        _ => ApiError::bad(format!("{p}: {e}")),
    })
}

const WIN_RESERVED: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1", "lpt2", "lpt3",
    "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// A single file/folder name (no separators, no `.`/`..`, Windows-safe everywhere so files can
/// move between the PC and WSL).
pub fn validate_name(name: &str) -> Result<&str, ApiError> {
    let bad = |m: &str| Err(ApiError::bad(format!("invalid name: {m}")));
    if name.is_empty() || name.trim().is_empty() {
        return bad("empty");
    }
    if name.len() > 255 {
        return bad("too long");
    }
    if name == "." || name == ".." {
        return bad("reserved");
    }
    if name.chars().any(|c| matches!(c, '/' | '\\' | '\0' | '<' | '>' | ':' | '"' | '|' | '?' | '*') || (c as u32) < 32) {
        return bad("contains / \\ : * ? \" < > | or control characters");
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return bad("must not end with a dot or space");
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    if WIN_RESERVED.contains(&stem.as_str()) {
        return bad("reserved device name");
    }
    Ok(name)
}

/// `name.ext` → `name (1).ext`, `name (2).ext`… until free.
fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    for n in 1..10_000 {
        let p = dir.join(format!("{stem} ({n}){ext}"));
        if !p.exists() {
            return p;
        }
    }
    dir.join(format!("{stem} ({}){ext}", ao_core::now_ms()))
}

fn to_ms(t: std::io::Result<SystemTime>) -> Option<i64> {
    t.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64)
}

fn path_str(p: &Path) -> String {
    p.to_string_lossy().to_string()
}

// ───────────────────────────── entries ─────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    pub name: String,
    pub path: String,
    /// dir | file | symlink
    pub kind: &'static str,
    pub size: Option<u64>,
    pub modified_ms: Option<i64>,
    pub hidden: bool,
    pub ext: Option<String>,
    pub mime: Option<String>,
}

#[cfg(windows)]
fn os_hidden(md: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    // HIDDEN | SYSTEM
    md.file_attributes() & 0x6 != 0
}
#[cfg(not(windows))]
fn os_hidden(_md: &std::fs::Metadata) -> bool {
    false
}

fn entry_for(path: &Path, md: Option<&std::fs::Metadata>, link: bool) -> Entry {
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path_str(path));
    let is_dir = md.map(|m| m.is_dir()).unwrap_or(false);
    let ext = if is_dir { None } else { path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()) };
    Entry {
        hidden: name.starts_with('.') || md.map(os_hidden).unwrap_or(false),
        kind: if is_dir {
            "dir"
        } else if link && md.is_none() {
            "symlink"
        } else {
            "file"
        },
        size: md.filter(|m| m.is_file()).map(|m| m.len()),
        modified_ms: md.and_then(|m| to_ms(m.modified())),
        mime: (!is_dir).then(|| mime_guess::from_path(path).first().map(|m| m.essence_str().to_string())).flatten(),
        ext,
        path: path_str(path),
        name,
    }
}

fn stat(path: &Path) -> Entry {
    let link = std::fs::symlink_metadata(path).map(|m| m.file_type().is_symlink()).unwrap_or(false);
    let md = std::fs::metadata(path).ok();
    entry_for(path, md.as_ref(), link)
}

fn list_dir(dir: &Path, hidden: bool) -> Result<Vec<Entry>, ApiError> {
    let rd = std::fs::read_dir(dir).map_err(|e| match e.kind() {
        std::io::ErrorKind::PermissionDenied => ApiError::bad(format!("access denied: {}", dir.display())),
        _ => ApiError::bad(format!("{}: {e}", dir.display())),
    })?;
    let mut out = Vec::new();
    for e in rd.flatten() {
        let path = e.path();
        let link = e.file_type().map(|t| t.is_symlink()).unwrap_or(false);
        // Follow symlinks/junctions for kind & size; broken links show as "symlink".
        let md = std::fs::metadata(&path).ok().or_else(|| if link { None } else { e.metadata().ok() });
        let ent = entry_for(&path, md.as_ref(), link);
        if !hidden && ent.hidden {
            continue;
        }
        out.push(ent);
    }
    out.sort_by(|a, b| {
        (a.kind != "dir").cmp(&(b.kind != "dir")).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

// ───────────────────────────── roots / recent ─────────────────────────────

fn quick_roots() -> Vec<FileRoot> {
    let mut v = Vec::new();
    let mut add = |id: &str, name: &str, p: Option<PathBuf>| {
        if let Some(p) = p.filter(|p| p.is_dir()) {
            v.push(FileRoot { id: id.into(), name: name.into(), path: Some(path_str(&p)), kind: "folder".into(), total: None, free: None });
        }
    };
    add("home", "Home", dirs::home_dir());
    add("desktop", "Desktop", dirs::desktop_dir());
    add("documents", "Documents", dirs::document_dir());
    add("downloads", "Downloads", dirs::download_dir());
    add("pictures", "Pictures", dirs::picture_dir());
    add("videos", "Videos", dirs::video_dir());
    add("music", "Music", dirs::audio_dir());
    v.insert(
        v.iter().position(|r| r.id != "home").unwrap_or(v.len()).min(1),
        FileRoot { id: "recent".into(), name: "Recent".into(), path: None, kind: "recent".into(), total: None, free: None },
    );
    v
}

fn drive_roots() -> Vec<FileRoot> {
    let Ok(disks) = sysinfo::Disks::new_with_refreshed_list() else { return vec![] };
    let mut v: Vec<FileRoot> = Vec::new();
    for d in disks.iter() {
        let mount = path_str(d.mount_point());
        let fs = d.file_system().to_string_lossy().to_ascii_lowercase();
        if d.total_space() == 0 || matches!(fs.as_str(), "tmpfs" | "devtmpfs" | "squashfs" | "overlay" | "ramfs") {
            continue;
        }
        if cfg!(unix)
            && ["/snap", "/run", "/dev", "/proc", "/sys", "/usr/lib/wsl", "/mnt/wslg", "/init", "/boot", "/var/lib/docker"]
                .iter()
                .any(|p| mount == *p || mount.starts_with(&format!("{p}/")))
        {
            continue;
        }
        if v.iter().any(|r| r.path.as_deref() == Some(mount.as_str())) {
            continue;
        }
        let label = d.name().to_string_lossy().to_string();
        let name = if cfg!(windows) {
            let letter = mount.trim_end_matches('\\');
            if label.is_empty() { format!("Local Disk ({letter})") } else { format!("{label} ({letter})") }
        } else if mount == "/" {
            "File system".to_string()
        } else {
            mount.rsplit('/').next().filter(|s| !s.is_empty()).unwrap_or(&mount).to_string()
        };
        v.push(FileRoot {
            id: format!("drive:{mount}"),
            name,
            path: Some(mount),
            kind: if d.is_removable() { "removable".into() } else { "drive".into() },
            total: Some(d.total_space()),
            free: Some(d.available_space()),
        });
    }
    v
}

const SKIP_DIRS: &[&str] = &["node_modules", ".git", "target", "__pycache__", ".venv", "venv", "$recycle.bin", "appdata"];

fn recent_files(limit: usize) -> Vec<Entry> {
    let roots: Vec<PathBuf> = [dirs::desktop_dir(), dirs::document_dir(), dirs::download_dir(), dirs::picture_dir(), dirs::video_dir()]
        .into_iter()
        .flatten()
        .filter(|p| p.is_dir())
        .collect();
    let mut found: Vec<(SystemTime, PathBuf, std::fs::Metadata)> = Vec::new();
    let mut budget = 25_000usize;
    let mut stack: Vec<(PathBuf, u8)> = roots.into_iter().map(|p| (p, 0)).collect();
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            if budget == 0 {
                break;
            }
            budget -= 1;
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name.starts_with('~') || name.eq_ignore_ascii_case("desktop.ini") {
                continue;
            }
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                if depth < 3 && !SKIP_DIRS.contains(&name.to_ascii_lowercase().as_str()) {
                    stack.push((e.path(), depth + 1));
                }
            } else if ft.is_file() {
                if let Ok(md) = e.metadata() {
                    if os_hidden(&md) {
                        continue;
                    }
                    if let Ok(m) = md.modified() {
                        found.push((m, e.path(), md));
                    }
                }
            }
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.truncate(limit);
    found.into_iter().map(|(_, p, md)| entry_for(&p, Some(&md), false)).collect()
}

// ───────────────────────────── download ─────────────────────────────

/// Parse a single-range `Range: bytes=…` header against a file of `len` bytes.
/// `Ok(None)` = no/ignored range, `Err(())` = unsatisfiable.
pub fn parse_range(h: &str, len: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(spec) = h.trim().strip_prefix("bytes=") else { return Ok(None) };
    if spec.contains(',') {
        return Ok(None); // multi-range: serve the whole file
    }
    let (a, b) = spec.split_once('-').ok_or(())?;
    let (a, b) = (a.trim(), b.trim());
    if len == 0 {
        return Err(());
    }
    let (start, end) = if a.is_empty() {
        let n: u64 = b.parse().map_err(|_| ())?;
        if n == 0 {
            return Err(());
        }
        (len.saturating_sub(n), len - 1)
    } else {
        let s: u64 = a.parse().map_err(|_| ())?;
        let e: u64 = if b.is_empty() { len - 1 } else { b.parse::<u64>().map_err(|_| ())?.min(len - 1) };
        (s, e)
    };
    if start > end || start >= len {
        return Err(());
    }
    Ok(Some((start, end)))
}

fn pct_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn content_disposition(name: &str, inline: bool) -> String {
    let ascii: String = name.chars().map(|c| if c.is_ascii() && c != '"' && c != '\\' && !c.is_control() { c } else { '_' }).collect();
    format!("{}; filename=\"{ascii}\"; filename*=UTF-8''{}", if inline { "inline" } else { "attachment" }, pct_encode(name))
}

#[derive(Deserialize)]
struct DownloadQuery {
    path: String,
    #[serde(default)]
    inline: bool,
}

async fn download(Query(q): Query<DownloadQuery>, headers: HeaderMap) -> ApiResult<Response> {
    let path = resolve(&q.path)?;
    let md = tokio::fs::metadata(&path).await?;
    if md.is_dir() {
        return Err(ApiError::bad("that's a folder; download individual files"));
    }
    let len = md.len();
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "download".into());
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    let mut file = tokio::fs::File::open(&path).await.map_err(|e| ApiError::bad(format!("cannot open: {e}")))?;

    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).map(|h| parse_range(h, len));
    let mut builder = Response::builder()
        .header(header::CONTENT_TYPE, mime.essence_str())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "private, no-cache")
        .header(header::CONTENT_DISPOSITION, content_disposition(&name, q.inline));
    if let Some(m) = md.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()) {
        builder = builder.header(header::ETAG, format!("\"{:x}-{:x}\"", m.as_secs(), len));
    }
    match range {
        Some(Err(())) => Ok(Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{len}"))
            .body(Body::empty())
            .map_err(ApiError::internal)?),
        Some(Ok(Some((start, end)))) => {
            file.seek(SeekFrom::Start(start)).await?;
            let n = end - start + 1;
            let stream = tokio_util::io::ReaderStream::with_capacity(file.take(n), 256 * 1024);
            builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
                .header(header::CONTENT_LENGTH, n)
                .body(Body::from_stream(stream))
                .map_err(ApiError::internal)
        }
        _ => {
            let stream = tokio_util::io::ReaderStream::with_capacity(file, 256 * 1024);
            builder.status(StatusCode::OK).header(header::CONTENT_LENGTH, len).body(Body::from_stream(stream)).map_err(ApiError::internal)
        }
    }
}

// ───────────────────────────── upload ─────────────────────────────

#[derive(Deserialize)]
struct UploadQuery {
    dir: String,
    #[serde(default)]
    overwrite: bool,
}

async fn upload(State(ctx): State<Ctx>, Query(q): Query<UploadQuery>, mut mp: Multipart) -> ApiResult<Json<Value>> {
    let dir = resolve(&q.dir)?;
    if !dir.is_dir() {
        return Err(ApiError::bad("dir is not a folder"));
    }
    let mut uploaded = Vec::new();
    while let Some(mut field) = mp.next_field().await.map_err(|e| ApiError::bad(format!("multipart: {e}")))? {
        let Some(raw) = field.file_name().map(|s| s.to_string()) else { continue };
        // Browsers may send a relative path (folder uploads); keep just the file name.
        let base = raw.rsplit(['/', '\\']).next().unwrap_or(&raw).to_string();
        let name = validate_name(&base)?.to_string();
        let target = if q.overwrite { dir.join(&name) } else { unique_path(&dir, &name) };
        if q.overwrite && target.is_dir() {
            return Err(ApiError::Conflict(format!("{name} is an existing folder")));
        }
        let partial = dir.join(format!(".{name}.{}.partial", ao_core::now_ms()));
        let mut f = tokio::fs::File::create(&partial).await.map_err(|e| ApiError::bad(format!("cannot write to {}: {e}", dir.display())))?;
        let mut size: u64 = 0;
        let res: Result<(), ApiError> = async {
            while let Some(chunk) = field.chunk().await.map_err(|e| ApiError::bad(format!("upload interrupted: {e}")))? {
                size += chunk.len() as u64;
                f.write_all(&chunk).await?;
            }
            f.flush().await?;
            f.sync_all().await.ok();
            Ok(())
        }
        .await;
        drop(f);
        if let Err(e) = res {
            let _ = tokio::fs::remove_file(&partial).await;
            return Err(e);
        }
        if let Err(e) = tokio::fs::rename(&partial, &target).await {
            let _ = tokio::fs::remove_file(&partial).await;
            return Err(ApiError::internal(format!("finalizing upload: {e}")));
        }
        uploaded.push(json!({ "name": target.file_name().map(|n| n.to_string_lossy().to_string()), "path": path_str(&target), "size": size }));
    }
    if uploaded.is_empty() {
        return Err(ApiError::bad("no files in upload"));
    }
    ctx.timeline().info(
        "files",
        if uploaded.len() == 1 {
            format!("Uploaded {}", uploaded[0]["name"].as_str().unwrap_or("file"))
        } else {
            format!("Uploaded {} files to {}", uploaded.len(), dir.display())
        },
    );
    Ok(Json(json!({ "uploaded": uploaded })))
}

// ───────────────────────────── mutations ─────────────────────────────

/// Refuse to delete/rename filesystem roots, the home folder and the top-level user folders.
fn guard_important(p: &Path) -> Result<(), ApiError> {
    // `/`, `C:\`, `\\server\share\` (canonical paths have no parent at the root).
    if p.parent().is_none() {
        return Err(ApiError::bad("refusing to modify a drive root"));
    }
    let important = [dirs::home_dir(), dirs::desktop_dir(), dirs::document_dir(), dirs::download_dir(), dirs::picture_dir()];
    for i in important.into_iter().flatten() {
        if dunce::canonicalize(&i).map(|c| c == p).unwrap_or(false) {
            return Err(ApiError::bad(format!("refusing to modify {}", p.display())));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct MkdirBody {
    parent: String,
    name: String,
}

async fn mkdir(Json(b): Json<MkdirBody>) -> ApiResult<Json<Entry>> {
    let parent = resolve(&b.parent)?;
    let name = validate_name(b.name.trim())?.to_string();
    let target = parent.join(&name);
    if target.exists() {
        return Err(ApiError::Conflict(format!("{name} already exists")));
    }
    tokio::fs::create_dir(&target).await.map_err(|e| ApiError::bad(format!("cannot create folder: {e}")))?;
    Ok(Json(blocking(move || Ok(stat(&target))).await?))
}

#[derive(Deserialize)]
struct DeleteBody {
    paths: Vec<String>,
    #[serde(default)]
    permanent: bool,
}

pub async fn delete(ctx: &Ctx, paths: Vec<String>, permanent: bool) -> Result<Value, ApiError> {
    if paths.is_empty() {
        return Err(ApiError::bad("paths is empty"));
    }
    if paths.len() > 1000 {
        return Err(ApiError::bad("too many paths (max 1000)"));
    }
    let mut resolved = Vec::new();
    for p in &paths {
        let r = resolve(p)?;
        guard_important(&r)?;
        resolved.push(r);
    }
    let n = resolved.len();
    let first = resolved[0].file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    blocking(move || {
        if permanent {
            for p in &resolved {
                let md = std::fs::symlink_metadata(p)?;
                if md.is_dir() {
                    std::fs::remove_dir_all(p)?;
                } else {
                    std::fs::remove_file(p)?;
                }
            }
            Ok(())
        } else {
            ops::on_fresh_thread(move || {
                trash::delete_all(&resolved).map_err(|e| {
                    ApiError::bad(format!("moving to the recycle bin failed ({e}); retry with permanent=true to delete permanently"))
                })
            })
        }
    })
    .await?;
    let what = if n == 1 { first } else { format!("{n} items") };
    ctx.timeline().warn("files", if permanent { format!("Permanently deleted {what}") } else { format!("Moved {what} to the recycle bin") });
    Ok(json!({ "ok": true, "deleted": n, "permanent": permanent }))
}

async fn post_delete(State(ctx): State<Ctx>, Json(b): Json<DeleteBody>) -> ApiResult<Json<Value>> {
    Ok(Json(delete(&ctx, b.paths, b.permanent).await?))
}

#[derive(Deserialize)]
struct RenameBody {
    path: String,
    new_name: String,
}

async fn rename(Json(b): Json<RenameBody>) -> ApiResult<Json<Entry>> {
    let src = resolve(&b.path)?;
    guard_important(&src)?;
    let name = validate_name(b.new_name.trim())?.to_string();
    let parent = src.parent().ok_or_else(|| ApiError::bad("cannot rename a root"))?;
    let dst = parent.join(&name);
    // Allow case-only renames on case-insensitive file systems.
    let same = dst.to_string_lossy().eq_ignore_ascii_case(&src.to_string_lossy());
    if dst.exists() && !same {
        return Err(ApiError::Conflict(format!("{name} already exists")));
    }
    tokio::fs::rename(&src, &dst).await.map_err(|e| ApiError::bad(format!("rename failed: {e}")))?;
    Ok(Json(blocking(move || Ok(stat(&dst))).await?))
}

#[derive(Deserialize)]
struct PathBody {
    path: String,
}

pub async fn open(ctx: &Ctx, path: &str) -> Result<Value, ApiError> {
    let p = resolve(path)?;
    platform::open_path(&p).await?;
    ctx.timeline().info("files", format!("Opened {}", p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| path_str(&p))));
    Ok(json!({ "ok": true, "path": path_str(&p) }))
}

async fn post_open(State(ctx): State<Ctx>, Json(b): Json<PathBody>) -> ApiResult<Json<Value>> {
    Ok(Json(open(&ctx, &b.path).await?))
}

// ───────────────────────────── thumbnails ─────────────────────────────

type ThumbKey = (PathBuf, i64, u64, u32);

struct ThumbCache {
    items: VecDeque<(ThumbKey, bytes::Bytes)>,
    bytes: usize,
}

static THUMBS: Lazy<Mutex<ThumbCache>> = Lazy::new(|| Mutex::new(ThumbCache { items: VecDeque::new(), bytes: 0 }));

fn thumb_get(k: &ThumbKey) -> Option<bytes::Bytes> {
    THUMBS.lock().items.iter().find(|(kk, _)| kk == k).map(|(_, b)| b.clone())
}

fn thumb_put(k: ThumbKey, b: bytes::Bytes) {
    let mut c = THUMBS.lock();
    c.bytes += b.len();
    c.items.push_back((k, b));
    while c.items.len() > THUMB_CACHE_ENTRIES || c.bytes > THUMB_CACHE_BYTES {
        match c.items.pop_front() {
            Some((_, old)) => c.bytes -= old.len(),
            None => break,
        }
    }
}

fn make_thumb(path: &Path, size: u32) -> Result<Vec<u8>, ApiError> {
    use image::{DynamicImage, ImageDecoder, ImageReader};
    let reader = ImageReader::open(path)
        .map_err(|e| ApiError::bad(format!("cannot open image: {e}")))?
        .with_guessed_format()
        .map_err(|e| ApiError::bad(format!("cannot read image: {e}")))?;
    let mut dec = reader.into_decoder().map_err(|e| ApiError::bad(format!("unsupported image: {e}")))?;
    let orientation = dec.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(dec).map_err(|e| ApiError::bad(format!("cannot decode image: {e}")))?;
    img.apply_orientation(orientation);
    let thumb = img.thumbnail(size, size).to_rgb8();
    let mut buf = Vec::with_capacity(32 * 1024);
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 80)
        .encode_image(&thumb)
        .map_err(|e| ApiError::internal(format!("jpeg encode: {e}")))?;
    Ok(buf)
}

#[derive(Deserialize)]
struct ThumbQuery {
    path: String,
    size: Option<u32>,
}

async fn thumb(Query(q): Query<ThumbQuery>) -> ApiResult<Response> {
    let path = resolve(&q.path)?;
    let size = q.size.unwrap_or(256).clamp(32, 1024);
    let mime = mime_guess::from_path(&path).first();
    if !mime.as_ref().map(|m| m.type_() == mime_guess::mime::IMAGE).unwrap_or(false) {
        return Err(ApiError::bad("not an image"));
    }
    let md = tokio::fs::metadata(&path).await?;
    if !md.is_file() {
        return Err(ApiError::bad("not a file"));
    }
    if md.len() > THUMB_MAX_FILE {
        return Err(ApiError::bad("image too large for a thumbnail"));
    }
    let key: ThumbKey = (path.clone(), to_ms(md.modified()).unwrap_or(0), md.len(), size);
    let data = match thumb_get(&key) {
        Some(b) => b,
        None => {
            let p = path.clone();
            let b = bytes::Bytes::from(blocking(move || make_thumb(&p, size)).await?);
            thumb_put(key, b.clone());
            b
        }
    };
    Ok((
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg")),
            (header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=86400")),
        ],
        data,
    )
        .into_response())
}

// ───────────────────────────── HTTP ─────────────────────────────

async fn roots(State(ctx): State<Ctx>) -> Json<Value> {
    let quick = blocking(|| Ok(quick_roots())).await.unwrap_or_default();
    let drives = blocking(|| Ok(drive_roots())).await.unwrap_or_default();
    let c = ctx.clone();
    // UNC paths (\\wsl.localhost) can hang while the WSL VM boots: cap the wait.
    let extra = tokio::time::timeout(Duration::from_secs(3), tokio::task::spawn_blocking(move || platform::extra_roots(&c)))
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_default();
    Json(json!({
        "quick": quick,
        "drives": drives,
        "other": extra,
        "home": dirs::home_dir().map(|p| path_str(&p)),
        "separator": std::path::MAIN_SEPARATOR.to_string(),
    }))
}

#[derive(Deserialize)]
struct ListQuery {
    path: String,
    #[serde(default)]
    hidden: bool,
}

async fn list(Query(q): Query<ListQuery>) -> ApiResult<Json<Value>> {
    let dir = resolve(&q.path)?;
    if !dir.is_dir() {
        return Err(ApiError::bad("not a folder"));
    }
    let d = dir.clone();
    let hidden = q.hidden;
    let entries = blocking(move || list_dir(&d, hidden)).await?;
    Ok(Json(json!({
        "path": path_str(&dir),
        "parent": dir.parent().map(path_str),
        "entries": entries,
    })))
}

#[derive(Deserialize)]
struct RecentQuery {
    limit: Option<usize>,
}

async fn recent(Query(q): Query<RecentQuery>) -> ApiResult<Json<Value>> {
    let limit = q.limit.unwrap_or(60).clamp(1, 500);
    let entries = blocking(move || Ok(recent_files(limit))).await?;
    Ok(Json(json!({ "entries": entries })))
}

async fn stat_route(Query(q): Query<PathBody>) -> ApiResult<Json<Entry>> {
    let p = resolve(&q.path)?;
    Ok(Json(blocking(move || Ok(stat(&p))).await?))
}

// ───────────────────────────── search ─────────────────────────────

const SEARCH_SKIP: &[&str] = &["node_modules", ".git", "target", "__pycache__", "$recycle.bin", "system volume information", ".cache", ".venv"];

/// Match score of a file name against lowercase query terms (all must appear); higher is better.
pub fn search_score(name: &str, terms: &[String]) -> Option<u8> {
    let n = name.to_lowercase();
    if terms.is_empty() || !terms.iter().all(|t| n.contains(t.as_str())) {
        return None;
    }
    let q = terms.join(" ");
    let stem = n.rsplit_once('.').map(|(a, _)| a).unwrap_or(&n);
    Some(if n == q || stem == q {
        3
    } else if n.starts_with(&terms[0]) {
        2
    } else {
        1
    })
}

fn search_walk(root: &Path, terms: &[String], hidden: bool, limit: usize, max_depth: usize) -> Value {
    let started = std::time::Instant::now();
    let deadline = Duration::from_secs(8);
    let max_scan = 200_000usize;
    let mut found: Vec<(u8, Entry)> = Vec::new();
    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::from([(root.to_path_buf(), 0)]);
    let mut scanned = 0usize;
    let mut truncated = false;
    'outer: while let Some((dir, depth)) = queue.pop_front() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            scanned += 1;
            if scanned > max_scan || started.elapsed() > deadline {
                truncated = true;
                break 'outer;
            }
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(ft) = e.file_type() else { continue };
            if !hidden && name.starts_with('.') {
                continue;
            }
            let path = e.path();
            if let Some(score) = search_score(&name, terms) {
                let md = std::fs::metadata(&path).ok();
                let ent = entry_for(&path, md.as_ref(), ft.is_symlink());
                if hidden || !ent.hidden {
                    found.push((score, ent));
                    if found.len() >= limit * 4 {
                        truncated = true;
                        break 'outer;
                    }
                }
            }
            // Don't follow links/junctions (loops) or descend into bulky tool folders.
            if ft.is_dir() && !ft.is_symlink() && depth < max_depth && !SEARCH_SKIP.contains(&name.to_lowercase().as_str()) {
                queue.push_back((path, depth + 1));
            }
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.modified_ms.cmp(&a.1.modified_ms)));
    if found.len() > limit {
        truncated = true;
        found.truncate(limit);
    }
    json!({
        "path": path_str(root),
        "results": found.into_iter().map(|(_, e)| e).collect::<Vec<_>>(),
        "scanned": scanned,
        "truncated": truncated,
        "elapsed_ms": started.elapsed().as_millis() as u64,
    })
}

#[derive(Deserialize)]
struct SearchQuery {
    path: String,
    q: String,
    #[serde(default)]
    hidden: bool,
    limit: Option<usize>,
    depth: Option<usize>,
}

async fn search(Query(q): Query<SearchQuery>) -> ApiResult<Json<Value>> {
    let dir = resolve(&q.path)?;
    if !dir.is_dir() {
        return Err(ApiError::bad("not a folder"));
    }
    let terms: Vec<String> = q.q.split_whitespace().map(str::to_lowercase).collect();
    if terms.is_empty() || q.q.trim().chars().count() < 2 {
        return Err(ApiError::bad("search needs at least 2 characters"));
    }
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let depth = q.depth.unwrap_or(12).clamp(1, 32);
    let hidden = q.hidden;
    let mut v = blocking(move || Ok(search_walk(&dir, &terms, hidden, limit, depth))).await?;
    v["query"] = json!(q.q.trim());
    Ok(Json(v))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/files/roots", get(roots))
        .route("/files/recent", get(recent))
        .route("/files/list", get(list))
        .route("/files/stat", get(stat_route))
        .route("/files/search", get(search))
        .route("/files/download", get(download))
        .route("/files/upload", post(upload).layer(DefaultBodyLimit::disable()))
        .route("/files/mkdir", post(mkdir))
        .route("/files/delete", post(post_delete))
        .route("/files/rename", post(rename))
        .route("/files/open", post(post_open))
        .route("/files/thumb", get(thumb))
        .merge(ops::router())
        .merge(scan::router())
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("files", true);
    let a = ctx.actions();
    a.register(spec("files.open", "Open a file or folder on the PC with its default app").args(json!({"path": "absolute path"})), |ctx, v| async move {
        let b: PathBody = args(v)?;
        open(&ctx, &b.path).await
    });
    a.register(
        spec("files.delete", "Delete files (to the recycle bin unless permanent)")
            .args(json!({"paths": ["absolute path"], "permanent": "bool (optional)"}))
            .danger(),
        |ctx, v| async move {
            let b: DeleteBody = args(v)?;
            delete(&ctx, b.paths, b.permanent).await
        },
    );
    a.register(
        spec("files.restore", "Put deleted items back from the recycle bin").args(json!({"paths": ["original absolute path"]})),
        |ctx, v| async move {
            let b: DeleteBody = args(v)?;
            ops::restore(&ctx, b.paths).await
        },
    );
    a.register(
        spec("files.move", "Move files/folders into another folder (name clashes get \" (1)\")")
            .args(json!({"paths": ["absolute path"], "dest": "absolute folder path"})),
        |ctx, v| async move { ops::transfer(&ctx, args(v)?, false).await },
    );
    a.register(
        spec("files.copy", "Copy files/folders into another folder (name clashes get \" (1)\")")
            .args(json!({"paths": ["absolute path"], "dest": "absolute folder path"})),
        |ctx, v| async move { ops::transfer(&ctx, args(v)?, true).await },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_scores() {
        let t = |s: &str| s.split_whitespace().map(str::to_lowercase).collect::<Vec<_>>();
        assert_eq!(search_score("Budget 2026.xlsx", &t("budget")), Some(2));
        assert_eq!(search_score("budget.xlsx", &t("Budget")), Some(3));
        assert_eq!(search_score("Old budget 2026.xlsx", &t("budget 2026")), Some(1));
        assert_eq!(search_score("notes.txt", &t("budget")), None);
        assert_eq!(search_score("Budget.xlsx", &t("budget 2027")), None);
        assert_eq!(search_score("anything", &[]), None);
    }

    #[test]
    fn names() {
        assert!(validate_name("report.pdf").is_ok());
        assert!(validate_name("My Photos 2024").is_ok());
        assert!(validate_name("..").is_err());
        assert!(validate_name("a/b").is_err());
        assert!(validate_name("a\\b").is_err());
        assert!(validate_name("CON").is_err());
        assert!(validate_name("con.txt").is_err());
        assert!(validate_name("x:y").is_err());
        assert!(validate_name("trailing.").is_err());
        assert!(validate_name("").is_err());
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-99", 1000), Ok(Some((0, 99))));
        assert_eq!(parse_range("bytes=500-", 1000), Ok(Some((500, 999))));
        assert_eq!(parse_range("bytes=-100", 1000), Ok(Some((900, 999))));
        assert_eq!(parse_range("bytes=900-5000", 1000), Ok(Some((900, 999))));
        assert_eq!(parse_range("bytes=1000-", 1000), Err(()));
        assert_eq!(parse_range("bytes=0-1,5-6", 1000), Ok(None));
        assert_eq!(parse_range("items=0-1", 1000), Ok(None));
    }

    #[test]
    fn resolve_rejects_weird_paths() {
        assert!(resolve("").is_err());
        assert!(resolve("relative/path").is_err());
        assert!(resolve("/tmp/../etc").is_err());
        assert!(resolve("/tmp\0x").is_err());
        #[cfg(unix)]
        assert!(resolve("/tmp").is_ok());
    }

    #[test]
    fn disposition_encodes_utf8() {
        let d = content_disposition("résumé \"1\".pdf", false);
        assert!(d.starts_with("attachment; filename=\"r_sum_ _1_.pdf\""));
        assert!(d.contains("filename*=UTF-8''r%C3%A9sum%C3%A9%20%221%22.pdf"));
    }

    #[test]
    fn unique_names() {
        let dir = std::env::temp_dir().join(format!("ao-files-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), b"x").unwrap();
        assert_eq!(unique_path(&dir, "a.txt"), dir.join("a (1).txt"));
        assert_eq!(unique_path(&dir, "b.txt"), dir.join("b.txt"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
