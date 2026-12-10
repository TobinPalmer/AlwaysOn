//! `/files/duplicates` (size → partial hash → full SHA-256) and `/files/usage` (budgeted folder
//! sizes and categories). Both walks never follow symlinks/junctions and stop at a time budget (`partial` /
//! `truncated` flags tell the client the numbers are lower bounds).

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use ao_core::{ApiError, ApiResult};
use axum::extract::Query;
use axum::routing::get;
use axum::Json;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{drive_roots, os_hidden, path_str, resolve, stat, to_ms, SKIP_DIRS};
use crate::util::blocking;

// ───────────────────────────── duplicates ─────────────────────────────

const DUP_WALK_BUDGET: Duration = Duration::from_secs(20);
const DUP_TOTAL_BUDGET: Duration = Duration::from_secs(50);
const DUP_MAX_FILES: usize = 500_000;
const DUP_MAX_GROUPS: usize = 300;
const PARTIAL: u64 = 64 * 1024;

/// `name (1).ext`, `name(2)`, `name - Copy.ext` (what Explorer / browsers produce for copies).
pub fn is_copy_name(name: &str) -> bool {
    let stem = match name.rfind('.') {
        Some(i) if i > 0 => &name[..i],
        _ => name,
    }
    .trim_end()
    .to_lowercase();
    if stem.ends_with("- copy") {
        return true;
    }
    if let Some(inner) = stem.strip_suffix(')') {
        if let Some(i) = inner.rfind('(') {
            let n = &inner[i + 1..];
            return !n.is_empty() && n.chars().all(|c| c.is_ascii_digit());
        }
    }
    false
}

/// Lower = better copy to keep: library folders beat Downloads/Desktop, original names beat "(1)".
pub fn keep_rank(path: &str, name: &str) -> u8 {
    let p = path.replace('\\', "/").to_lowercase();
    let transient = p.contains("/downloads/") || p.contains("/desktop/");
    u8::from(transient) + if is_copy_name(name) { 2 } else { 0 }
}

struct Cand {
    path: PathBuf,
    name: String,
    modified: i64,
}

fn hash_file(p: &Path, size: u64, partial: bool) -> std::io::Result<[u8; 32]> {
    let mut f = std::fs::File::open(p)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    if partial && size > 2 * PARTIAL {
        let mut head = vec![0u8; PARTIAL as usize];
        f.read_exact(&mut head)?;
        h.update(&head);
        f.seek(SeekFrom::End(-(PARTIAL as i64)))?;
        f.read_exact(&mut head)?;
        h.update(&head);
    } else {
        loop {
            let n = f.read(&mut buf)?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
        }
    }
    Ok(h.finalize().into())
}

/// Split `files` into groups of identical hashes (only groups of 2+ survive).
fn split_by_hash(files: Vec<Cand>, size: u64, partial: bool) -> Vec<Vec<Cand>> {
    let mut by: HashMap<[u8; 32], Vec<Cand>> = HashMap::new();
    for c in files {
        if let Ok(h) = hash_file(&c.path, size, partial) {
            by.entry(h).or_default().push(c);
        }
    }
    by.into_values().filter(|g| g.len() > 1).collect()
}

fn skip_dir(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    SKIP_DIRS.contains(&n.as_str()) || n == "system volume information" || n == "windows" || n == "$windows.~ws"
}

fn duplicates_blocking(root: PathBuf, min_size: u64, hidden: bool) -> Value {
    let t0 = Instant::now();
    let mut by_size: HashMap<u64, Vec<Cand>> = HashMap::new();
    let mut scanned = 0usize;
    let mut truncated = false;
    let mut stack = vec![root.clone()];
    'walk: while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            scanned += 1;
            if scanned >= DUP_MAX_FILES || t0.elapsed() > DUP_WALK_BUDGET {
                truncated = true;
                break 'walk;
            }
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(md) = e.metadata() else { continue };
            if !hidden && (name.starts_with('.') || os_hidden(&md)) {
                continue;
            }
            if ft.is_dir() {
                if !skip_dir(&name) {
                    stack.push(e.path());
                }
            } else if ft.is_file() && md.len() >= min_size {
                by_size.entry(md.len()).or_default().push(Cand { path: e.path(), name, modified: to_ms(md.modified()).unwrap_or(0) });
            }
        }
    }
    // Biggest sizes first so the time budget goes to the groups that free the most space.
    let mut sizes: Vec<(u64, Vec<Cand>)> = by_size.into_iter().filter(|(_, v)| v.len() > 1).collect();
    sizes.sort_by_key(|(s, v)| std::cmp::Reverse(s * (v.len() as u64 - 1)));
    let mut groups: Vec<(u64, Vec<Cand>)> = Vec::new();
    for (size, files) in sizes {
        if t0.elapsed() > DUP_TOTAL_BUDGET || groups.len() >= DUP_MAX_GROUPS {
            truncated = true;
            break;
        }
        for g in split_by_hash(files, size, true) {
            let full = if size > 2 * PARTIAL { split_by_hash(g, size, false) } else { vec![g] };
            groups.extend(full.into_iter().map(|g| (size, g)));
        }
    }
    let mut out: Vec<Value> = groups
        .into_iter()
        .map(|(size, mut g)| {
            g.sort_by(|a, b| keep_rank(&path_str(&a.path), &a.name).cmp(&keep_rank(&path_str(&b.path), &b.name)).then(a.modified.cmp(&b.modified)));
            let entries: Vec<_> = g.iter().map(|c| stat(&c.path)).collect();
            json!({ "size": size, "keep": path_str(&g[0].path), "entries": entries, "wasted": size * (g.len() as u64 - 1) })
        })
        .collect();
    out.sort_by_key(|g| std::cmp::Reverse(g["wasted"].as_u64().unwrap_or(0)));
    out.truncate(DUP_MAX_GROUPS);
    let wasted: u64 = out.iter().filter_map(|g| g["wasted"].as_u64()).sum();
    json!({
        "path": path_str(&root),
        "groups": out,
        "wasted": wasted,
        "scanned": scanned,
        "elapsed_ms": t0.elapsed().as_millis() as u64,
        "truncated": truncated,
    })
}

#[derive(Deserialize)]
struct DupQuery {
    path: Option<String>,
    min_size: Option<u64>,
    #[serde(default)]
    hidden: bool,
}

async fn duplicates(Query(q): Query<DupQuery>) -> ApiResult<Json<Value>> {
    let root = match q.path.as_deref().filter(|p| !p.trim().is_empty()) {
        Some(p) => resolve(p)?,
        None => dirs::home_dir().ok_or_else(|| ApiError::internal("no home folder"))?,
    };
    if !root.is_dir() {
        return Err(ApiError::bad(format!("{} is not a folder", root.display())));
    }
    let min = q.min_size.unwrap_or(1024 * 1024).max(1);
    Ok(Json(blocking(move || Ok(duplicates_blocking(root, min, q.hidden))).await?))
}

// ───────────────────────────── usage ─────────────────────────────

const USAGE_BUDGET: Duration = Duration::from_secs(40);
const USAGE_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const USAGE_FOLDERS: usize = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Cat {
    Games,
    Apps,
    Media,
    System,
    Docs,
    Other,
}

impl Cat {
    const ALL: [Cat; 6] = [Cat::Games, Cat::Apps, Cat::Media, Cat::System, Cat::Docs, Cat::Other];
    fn id(self) -> &'static str {
        match self {
            Cat::Games => "games",
            Cat::Apps => "apps",
            Cat::Media => "media",
            Cat::System => "system",
            Cat::Docs => "docs",
            Cat::Other => "other",
        }
    }
    fn label(self) -> &'static str {
        match self {
            Cat::Games => "Games",
            Cat::Apps => "Apps",
            Cat::Media => "Photos & Videos",
            Cat::System => "System",
            Cat::Docs => "Documents & Downloads",
            Cat::Other => "Other",
        }
    }
    fn idx(self) -> usize {
        Cat::ALL.iter().position(|c| *c == self).unwrap_or(5)
    }
}

/// Category a folder imposes on everything below it (`top`: the folder sits at a drive root).
/// Games win over Apps (Steam lives under Program Files).
pub fn dir_context(name: &str, top: bool) -> Option<Cat> {
    let n = name.to_lowercase();
    Some(match n.as_str() {
        "steamapps" | "steamlibrary" | "epic games" | "riot games" | "gog games" | "xboxgames" | "games" | "battle.net" | "ea games" => Cat::Games,
        "program files" | "program files (x86)" | "programdata" | "applications" | "appdata" | ".local" | ".cache" | "node_modules" => {
            Cat::Apps
        }
        "opt" | "usr" if top => Cat::Apps,
        "windows" | "$recycle.bin" | "system volume information" | "recovery" | "$windows.~bt" | "$windows.~ws" | "$winreagent" if top => {
            Cat::System
        }
        "var" | "boot" | "system" | "library" | "private" if top => Cat::System,
        "downloads" | "documents" | "desktop" => Cat::Docs,
        _ => return None,
    })
}

/// Category of a file from its extension and the folder context it lives in.
pub fn file_cat(name: &str, ctx: Option<Cat>) -> Cat {
    if let Some(c @ (Cat::Games | Cat::Apps | Cat::System)) = ctx {
        return c;
    }
    let lower = name.to_lowercase();
    if matches!(lower.as_str(), "pagefile.sys" | "hiberfil.sys" | "swapfile.sys" | "dumpstack.log" | "swapfile" | "swap.img") {
        return Cat::System;
    }
    let ext = lower.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    match ext {
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "heic" | "heif" | "bmp" | "tif" | "tiff" | "raw" | "dng" | "cr2" | "cr3" | "nef" | "arw"
        | "mp4" | "mov" | "mkv" | "avi" | "wmv" | "webm" | "m4v" | "mts" | "m2ts" | "3gp" | "mp3" | "flac" | "wav" | "m4a" | "aac"
        | "ogg" | "opus" => Cat::Media,
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "odt" | "ods" | "odp" | "txt" | "md" | "csv" | "rtf" | "epub"
        | "pages" | "numbers" | "key" => Cat::Docs,
        "exe" | "dll" | "msi" | "msix" | "appx" | "sys" | "so" | "appimage" | "deb" | "rpm" | "dmg" | "pkg" => Cat::Apps,
        _ if ctx == Some(Cat::Docs) => Cat::Docs,
        _ => Cat::Other,
    }
}

#[derive(Default)]
struct Tally {
    size: u64,
    items: u64,
    cats: [u64; 6],
}

/// Sum a subtree (never following links) until `deadline`; returns false when cut short.
fn tally_tree(dir: &Path, ctx: Option<Cat>, deadline: Instant, t: &mut Tally) -> bool {
    let mut stack = vec![(dir.to_path_buf(), ctx)];
    while let Some((d, ctx)) = stack.pop() {
        if Instant::now() > deadline {
            return false;
        }
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            t.items += 1;
            let name = e.file_name().to_string_lossy().to_string();
            if ft.is_dir() {
                stack.push((e.path(), dir_context(&name, false).filter(|c| ctx != Some(Cat::Games) || *c == Cat::Games).or(ctx)));
            } else if let Ok(md) = e.metadata() {
                let len = md.len();
                t.size += len;
                t.cats[file_cat(&name, ctx).idx()] += len;
            }
        }
    }
    true
}

fn usage_blocking(root: PathBuf) -> Result<Value, ApiError> {
    let t0 = Instant::now();
    let deadline = t0 + USAGE_BUDGET;
    let at_top = root.parent().is_none();
    // Volume numbers: the drive whose mount point is the longest prefix of the path.
    let drive = drive_roots()
        .into_iter()
        .filter(|r| r.path.as_deref().is_some_and(|m| root.starts_with(m)))
        .max_by_key(|r| r.path.as_ref().map(|m| m.len()).unwrap_or(0));
    let rd = std::fs::read_dir(&root).map_err(|e| ApiError::bad(format!("{}: {e}", root.display())))?;
    let mut cats = [0u64; 6];
    let mut folders = Vec::new();
    let mut partial = false;
    let mut scanned = 0u64;
    for e in rd.flatten() {
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        let name = e.file_name().to_string_lossy().to_string();
        let path = e.path();
        let mut t = Tally::default();
        if ft.is_dir() {
            if !partial && !tally_tree(&path, dir_context(&name, at_top), deadline, &mut t) {
                partial = true;
            }
        } else if let Ok(md) = e.metadata() {
            t.size = md.len();
            t.items = 1;
            t.cats[file_cat(&name, None).idx()] = md.len();
        }
        for (a, b) in cats.iter_mut().zip(t.cats) {
            *a += b;
        }
        scanned += t.size;
        folders.push((name, path, t.size, t.items));
    }
    folders.sort_by_key(|f| std::cmp::Reverse(f.2));
    let (total, free) = (drive.as_ref().and_then(|d| d.total), drive.as_ref().and_then(|d| d.free));
    let is_volume = drive.as_ref().and_then(|d| d.path.as_deref()).is_some_and(|m| Path::new(m) == root);
    let used = match (is_volume, total, free) {
        (true, Some(t), Some(f)) => t.saturating_sub(f),
        _ => scanned,
    };
    // Space the walk couldn't see at a volume root (protected folders, other users, shadow copies,
    // file-system metadata) is reported as System.
    if is_volume && !partial {
        cats[Cat::System.idx()] += used.saturating_sub(scanned);
    }
    let mut categories: Vec<Value> =
        Cat::ALL.iter().filter(|c| cats[c.idx()] > 0).map(|c| json!({ "id": c.id(), "label": c.label(), "size": cats[c.idx()] })).collect();
    categories.sort_by_key(|c| std::cmp::Reverse(c["size"].as_u64().unwrap_or(0)));
    let folders: Vec<Value> = folders
        .into_iter()
        .take(USAGE_FOLDERS)
        .map(|(name, path, size, items)| json!({ "name": name, "path": path_str(&path), "size": size, "items": items }))
        .collect();
    Ok(json!({
        "path": path_str(&root),
        "total": total,
        "free": free,
        "used": used,
        "categories": categories,
        "folders": folders,
        "scanned_ms": ao_core::now_ms(),
        "elapsed_ms": t0.elapsed().as_millis() as u64,
        "partial": partial,
    }))
}

static USAGE_CACHE: Lazy<Mutex<HashMap<PathBuf, (Instant, Value)>>> = Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Deserialize)]
struct UsageQuery {
    path: Option<String>,
    #[serde(default)]
    refresh: bool,
}

/// Default: the volume holding the home folder (`C:\` / `/`).
fn default_usage_root() -> PathBuf {
    dirs::home_dir().and_then(|h| h.ancestors().last().map(Path::to_path_buf)).unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "C:\\" } else { "/" }))
}

async fn usage(Query(q): Query<UsageQuery>) -> ApiResult<Json<Value>> {
    let root = match q.path.as_deref().filter(|p| !p.trim().is_empty()) {
        Some(p) => resolve(p)?,
        None => resolve(&path_str(&default_usage_root()))?,
    };
    if !root.is_dir() {
        return Err(ApiError::bad(format!("{} is not a folder", root.display())));
    }
    if !q.refresh {
        let mut c = USAGE_CACHE.lock();
        c.retain(|_, (t, _)| t.elapsed() < USAGE_CACHE_TTL);
        if let Some((_, v)) = c.get(&root) {
            return Ok(Json(v.clone()));
        }
    }
    let r2 = root.clone();
    let v = blocking(move || usage_blocking(r2)).await?;
    USAGE_CACHE.lock().insert(root, (Instant::now(), v.clone()));
    Ok(Json(v))
}

pub(super) fn router() -> ao_core::ModRouter {
    axum::Router::new().route("/files/duplicates", get(duplicates)).route("/files/usage", get(usage))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copy_names() {
        assert!(is_copy_name("photo (1).jpg"));
        assert!(is_copy_name("photo(12).jpg"));
        assert!(is_copy_name("Report - Copy.docx"));
        assert!(is_copy_name("notes (3)"));
        assert!(!is_copy_name("photo.jpg"));
        assert!(!is_copy_name("Meeting (draft).docx"));
        assert!(!is_copy_name("().txt"));
        assert!(!is_copy_name(".bashrc"));
    }

    #[test]
    fn keep_ranking() {
        assert_eq!(keep_rank(r"C:\Users\t\Pictures\a.jpg", "a.jpg"), 0);
        assert_eq!(keep_rank(r"C:\Users\t\Downloads\a.jpg", "a.jpg"), 1);
        assert_eq!(keep_rank("/home/t/Pictures/a (1).jpg", "a (1).jpg"), 2);
        assert_eq!(keep_rank("/home/t/Desktop/a - Copy.jpg", "a - Copy.jpg"), 3);
    }

    #[test]
    fn categories() {
        assert_eq!(dir_context("Program Files (x86)", true), Some(Cat::Apps));
        assert_eq!(dir_context("steamapps", false), Some(Cat::Games));
        assert_eq!(dir_context("Windows", true), Some(Cat::System));
        assert_eq!(dir_context("Windows", false), None);
        assert_eq!(dir_context("Downloads", false), Some(Cat::Docs));
        assert_eq!(file_cat("clip.MP4", None), Cat::Media);
        assert_eq!(file_cat("clip.mp4", Some(Cat::Games)), Cat::Games);
        assert_eq!(file_cat("clip.mp4", Some(Cat::Docs)), Cat::Media);
        assert_eq!(file_cat("blob.bin", Some(Cat::Docs)), Cat::Docs);
        assert_eq!(file_cat("blob.bin", None), Cat::Other);
        assert_eq!(file_cat("pagefile.sys", None), Cat::System);
        assert_eq!(file_cat("setup.exe", None), Cat::Apps);
    }

    #[test]
    fn finds_content_duplicates() {
        let root = std::env::temp_dir().join(format!("ao-dups-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("Downloads")).unwrap();
        std::fs::create_dir_all(root.join("lib")).unwrap();
        let big: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        let mut other = big.clone();
        other[150_000] ^= 1; // same size, same head/tail, different middle
        std::fs::write(root.join("Downloads/a (1).bin"), &big).unwrap();
        std::fs::write(root.join("lib/a.bin"), &big).unwrap();
        std::fs::write(root.join("lib/b.bin"), &other).unwrap();
        std::fs::write(root.join("lib/small.txt"), b"tiny").unwrap();
        std::fs::write(root.join("lib/small2.txt"), b"tiny").unwrap();
        let v = duplicates_blocking(root.clone(), 1000, false);
        let groups = v["groups"].as_array().unwrap();
        assert_eq!(groups.len(), 1, "{v}");
        assert_eq!(groups[0]["entries"].as_array().unwrap().len(), 2);
        assert!(groups[0]["keep"].as_str().unwrap().ends_with("a.bin"));
        assert_eq!(v["wasted"], 300_000);
        let u = usage_blocking(root.clone()).unwrap();
        assert_eq!(u["folders"][0]["name"], "lib");
        assert!(u["categories"].as_array().unwrap().iter().any(|c| c["id"] == "docs"));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
