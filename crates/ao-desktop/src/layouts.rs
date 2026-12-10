//! Saved window layouts ("Work", "Gaming", …): a snapshot of which apps are open, on which
//! GlazeWM workspace / monitor, at which position, plus a list of apps the layout closes.
//! Restoring closes the excluded apps, launches the missing ones, moves running windows back
//! (GlazeWM workspace when GlazeWM is running, otherwise the saved window rectangle) and
//! focuses the saved workspace. Persisted in `<data>/desktop/layouts.json`.

use crate::apps;
use crate::platform::{self, Monitor, WindowAction, WindowInfo, WindowRect};
use crate::util::blocking;
use ao_core::actions::spec;
use ao_core::{cmd, now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, State};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::OnceLock;
use std::time::Duration;

const MAX_LAYOUTS: usize = 30;
const MAX_WINDOWS: usize = 60;
const MAX_CLOSE: usize = 30;
/// Workspace label used when GlazeWM isn't running (the PWA groups windows by it).
const NO_WORKSPACE: &str = "Desktop";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Placement {
    pub app: String,
    #[serde(default)]
    pub exe: String,
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub monitor: usize,
    #[serde(default)]
    pub rect: Option<WindowRect>,
    #[serde(default)]
    pub focused: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Layout {
    pub id: String,
    pub name: String,
    #[serde(default = "default_icon")]
    pub icon: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub windows: Vec<Placement>,
    /// App names (or exe file names) the layout closes.
    #[serde(default)]
    pub close: Vec<String>,
    /// GlazeWM workspace to focus after restoring.
    #[serde(default)]
    pub focus: Option<String>,
    #[serde(default)]
    pub created_ms: i64,
}

fn default_icon() -> String {
    "sidebar".into()
}

// ------------------------------------------------------------------------------------ pure helpers

/// Index of the monitor containing the rect's centre (nearest monitor when off-screen).
pub fn monitor_for(r: &WindowRect, mons: &[Monitor]) -> usize {
    let (cx, cy) = (r.x as i64 + r.width as i64 / 2, r.y as i64 + r.height as i64 / 2);
    let dist = |m: &Monitor| {
        let (x0, y0, x1, y1) = (m.x as i64, m.y as i64, m.x as i64 + m.width as i64, m.y as i64 + m.height as i64);
        let dx = if cx < x0 { x0 - cx } else if cx >= x1 { cx - x1 + 1 } else { 0 };
        let dy = if cy < y0 { y0 - cy } else if cy >= y1 { cy - y1 + 1 } else { 0 };
        dx * dx + dy * dy
    };
    mons.iter().min_by_key(|m| dist(m)).map(|m| m.index).unwrap_or(0)
}

/// URL-safe id from a name plus a short time-based suffix ("My Work" → "my-work-k3f").
pub fn make_id(name: &str, now: i64) -> String {
    let mut slug = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let slug = slug.trim_end_matches('-');
    let slug: String = if slug.is_empty() { "layout".into() } else { slug.chars().take(32).collect() };
    let mut n = now.unsigned_abs();
    let mut suf = String::new();
    for _ in 0..3 {
        suf.insert(0, char::from_digit((n % 36) as u32, 36).unwrap_or('0'));
        n /= 36;
    }
    format!("{slug}-{suf}")
}

pub fn summarize(ws: &[Placement], close: &[String]) -> String {
    let n = ws.len();
    let wss: HashSet<&str> = ws.iter().filter_map(|p| p.workspace.as_deref()).collect();
    let mons: HashSet<usize> = ws.iter().map(|p| p.monitor).collect();
    let plural = |n: usize, w: &str| if n == 1 { format!("1 {w}") } else { format!("{n} {w}s") };
    let mut s = if !wss.is_empty() {
        format!("{} across {}", plural(n, "window"), plural(wss.len(), "workspace"))
    } else if mons.len() > 1 {
        format!("{} on {}", plural(n, "window"), plural(mons.len(), "display"))
    } else {
        plural(n, "window")
    };
    if !close.is_empty() {
        s.push_str(&format!(" · closes {}", close.join(", ")));
    }
    s
}

fn exe_name(exe: &str) -> String {
    exe.rsplit(['\\', '/']).next().unwrap_or(exe).to_lowercase()
}

/// Does a running window belong to `app` (app name or exe file name, case-insensitive)?
pub fn is_app(w: &WindowInfo, app: &str) -> bool {
    let a = app.trim().to_lowercase();
    !a.is_empty() && (w.app.to_lowercase() == a || (!w.exe.is_empty() && (exe_name(&w.exe) == a || exe_name(&w.exe) == format!("{a}.exe"))))
}

/// Picks the running window for a placement: same exe first, then same app name; skips windows
/// already claimed by an earlier placement.
pub fn match_window(p: &Placement, wins: &[WindowInfo], used: &HashSet<i64>) -> Option<usize> {
    let free = |w: &&WindowInfo| !used.contains(&w.id);
    let by_exe = (!p.exe.is_empty()).then(|| wins.iter().position(|w| free(&w) && w.exe.eq_ignore_ascii_case(&p.exe))).flatten();
    by_exe.or_else(|| wins.iter().position(|w| free(&w) && w.app.eq_ignore_ascii_case(&p.app)))
}

/// Rects within a few pixels are considered "already in place".
fn same_rect(a: &WindowRect, b: &WindowRect) -> bool {
    a.maximized == b.maximized && (a.maximized || ((a.x - b.x).abs() <= 4 && (a.y - b.y).abs() <= 4 && (a.width - b.width).abs() <= 4 && (a.height - b.height).abs() <= 4))
}

/// Shape the PWA reads (`web/src/pages/control/mock/apps.ts` → `layoutOut`).
pub fn out(l: &Layout) -> Value {
    let mut apps: Vec<&str> = Vec::new();
    for p in &l.windows {
        if !apps.contains(&p.app.as_str()) {
            apps.push(&p.app);
        }
    }
    let focus = l.focus.clone().or_else(|| l.windows.iter().find(|p| p.focused).and_then(|p| p.workspace.clone())).unwrap_or_else(|| NO_WORKSPACE.into());
    json!({
        "id": l.id, "name": l.name, "icon": l.icon, "summary": l.summary, "apps": apps, "focus": focus,
        "windows": l.windows.iter().map(|p| json!({
            "app": p.app, "workspace": p.workspace.as_deref().unwrap_or(NO_WORKSPACE), "monitor": p.monitor,
        })).collect::<Vec<_>>(),
        "close": l.close, "created_ms": l.created_ms,
    })
}

/// (window handle, GlazeWM container id, workspace name) for every managed window.
fn glaze_windows(v: &Value) -> Vec<(i64, String, String)> {
    fn walk(v: &Value, ws: &str, out: &mut Vec<(i64, String, String)>) {
        for ch in v.get("children").and_then(|c| c.as_array()).into_iter().flatten() {
            if ch.get("type").and_then(|t| t.as_str()) == Some("window") {
                if let (Some(h), Some(id)) = (ch.get("handle").and_then(|h| h.as_i64()), ch.get("id").and_then(|i| i.as_str())) {
                    out.push((h, id.to_string(), ws.to_string()));
                }
            } else {
                walk(ch, ws, out);
            }
        }
    }
    let mut out = Vec::new();
    for w in v.get("workspaces").and_then(|w| w.as_array()).into_iter().flatten() {
        let name = w.get("name").and_then(|n| n.as_str()).unwrap_or_default();
        walk(w, name, &mut out);
    }
    out
}

fn focused_workspace(v: &Value) -> Option<String> {
    v.get("workspaces")?.as_array()?.iter().find(|w| w.get("hasFocus").and_then(|f| f.as_bool()) == Some(true))?.get("name")?.as_str().map(String::from)
}

fn safe_ws(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn safe_container_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

// ------------------------------------------------------------------------------------ store

fn store() -> &'static Mutex<Option<Vec<Layout>>> {
    static S: OnceLock<Mutex<Option<Vec<Layout>>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn file(ctx: &Ctx) -> std::path::PathBuf {
    ctx.paths().sub("desktop").join("layouts.json")
}

fn with_layouts<T>(ctx: &Ctx, f: impl FnOnce(&mut Vec<Layout>) -> (T, bool)) -> T {
    let mut g = store().lock();
    let list = g.get_or_insert_with(|| std::fs::read(file(ctx)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default());
    let (out, save) = f(list);
    if save {
        match serde_json::to_vec_pretty(&*list) {
            Ok(b) => {
                if let Err(e) = std::fs::write(file(ctx), b) {
                    tracing::warn!("saving layouts: {e}");
                }
            }
            Err(e) => tracing::warn!("saving layouts: {e}"),
        }
    }
    out
}

fn find(ctx: &Ctx, key: &str) -> ApiResult<Layout> {
    let k = key.trim().to_lowercase();
    with_layouts(ctx, |l| (l.iter().find(|x| x.id == key || x.name.to_lowercase() == k).cloned(), false)).ok_or_else(|| ApiError::NotFound("Layout not found".into()))
}

fn clean_close(close: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in close {
        let c = c.trim().to_string();
        if !c.is_empty() && c.len() <= 128 && !out.iter().any(|x| x.eq_ignore_ascii_case(&c)) && out.len() < MAX_CLOSE {
            out.push(c);
        }
    }
    out
}

// ------------------------------------------------------------------------------------ save / restore

async fn snapshot() -> ApiResult<(Vec<Placement>, Option<String>)> {
    let (wins, glaze) = tokio::join!(apps::windows(), apps::glaze_request("query workspaces"));
    let glaze = if cfg!(windows) { glaze.ok() } else { None };
    let gw = glaze.as_ref().map(glaze_windows).unwrap_or_default();
    let wins: Vec<WindowInfo> = wins?.into_iter().filter(|w| !w.minimized && !w.app.is_empty()).take(MAX_WINDOWS).collect();
    let ids: Vec<i64> = wins.iter().map(|w| w.id).collect();
    let (rects, mons) = blocking(move || Ok((ids.iter().map(|&id| platform::window_rect(id).ok()).collect::<Vec<_>>(), platform::monitors().unwrap_or_default()))).await?;
    let list = wins
        .iter()
        .zip(rects)
        .map(|(w, rect)| Placement {
            app: w.app.clone(),
            exe: w.exe.clone(),
            workspace: gw.iter().find(|g| g.0 == w.id).map(|g| g.2.clone()),
            monitor: rect.as_ref().map(|r| monitor_for(r, &mons)).unwrap_or(0),
            rect,
            focused: w.focused,
        })
        .collect();
    Ok((list, glaze.as_ref().and_then(focused_workspace)))
}

#[derive(Deserialize)]
struct SaveBody {
    name: Option<String>,
    icon: Option<String>,
    close: Option<Vec<String>>,
}

async fn save(ctx: &Ctx, b: SaveBody) -> ApiResult<Layout> {
    let name = b.name.as_deref().map(str::trim).filter(|n| !n.is_empty()).unwrap_or("My Layout").chars().take(64).collect::<String>();
    let (windows, focus) = snapshot().await?;
    if windows.is_empty() {
        return Err(ApiError::bad("no open windows to save"));
    }
    let close = clean_close(b.close.unwrap_or_default());
    let now = now_ms();
    let l = Layout {
        id: make_id(&name, now),
        summary: summarize(&windows, &close),
        name,
        icon: b.icon.filter(|i| !i.is_empty() && i.len() <= 32).unwrap_or_else(default_icon),
        windows,
        close,
        focus,
        created_ms: now,
    };
    with_layouts(ctx, |list| {
        if list.len() >= MAX_LAYOUTS {
            return (Err(ApiError::bad(format!("at most {MAX_LAYOUTS} layouts"))), false);
        }
        list.push(l.clone());
        (Ok(()), true)
    })?;
    ctx.timeline().info("apps", format!("Saved layout {}", l.name));
    Ok(l)
}

/// Moves one running window into its saved place. Returns true when something changed.
async fn place(w: &WindowInfo, p: &Placement, glaze: Option<&[(i64, String, String)]>) -> bool {
    if let (Some(gw), Some(ws)) = (glaze, p.workspace.as_deref()) {
        if let Some((_, cid, cur)) = gw.iter().find(|g| g.0 == w.id) {
            if cur == ws {
                return false;
            }
            if safe_ws(ws) && safe_container_id(cid) && apps::glaze_request(&format!("command focus --container-id {cid}")).await.is_ok() {
                return apps::glaze_request(&format!("command move --workspace {ws}")).await.is_ok();
            }
            return false;
        }
    }
    let Some(rect) = p.rect else { return false };
    let id = w.id;
    blocking(move || {
        let cur = platform::window_rect(id)?;
        if same_rect(&cur, &rect) {
            return Ok(false);
        }
        platform::set_window_rect(id, &rect)?;
        Ok(true)
    })
    .await
    .unwrap_or(false)
}

async fn glaze_state() -> Option<Vec<(i64, String, String)>> {
    if !cfg!(windows) {
        return None;
    }
    apps::glaze_request("query workspaces").await.ok().map(|v| glaze_windows(&v))
}

async fn launch_app(ctx: &Ctx, p: &Placement) -> bool {
    if apps::launch(ctx, None, Some(&p.app)).await.is_ok() {
        return true;
    }
    // Not a Start-menu entry: hand the saved exe to the (non-elevated) shell.
    if cfg!(windows) && p.exe.to_lowercase().ends_with(".exe") && std::path::Path::new(&p.exe).is_file() {
        // (explorer.exe's exit code is meaningless here, so it isn't checked.)
        let _ = cmd::run("explorer.exe", &[&p.exe], Duration::from_secs(10)).await;
        return true;
    }
    false
}

async fn restore(ctx: &Ctx, key: &str) -> ApiResult<Value> {
    let l = find(ctx, key)?;
    let wins = apps::windows().await?;

    // 1. close
    let mut closed: Vec<String> = Vec::new();
    let mut gone: HashSet<i64> = HashSet::new();
    for w in &wins {
        if l.close.iter().any(|c| is_app(w, c)) {
            let id = w.id;
            if blocking(move || platform::window_action(id, WindowAction::Close)).await.is_ok() {
                gone.insert(id);
                if !closed.contains(&w.app) {
                    closed.push(w.app.clone());
                }
            }
        }
    }
    let wins: Vec<WindowInfo> = wins.into_iter().filter(|w| !gone.contains(&w.id)).collect();

    // 2. move running windows, launch missing apps
    let glaze = glaze_state().await;
    let mut used: HashSet<i64> = HashSet::new();
    let mut moved = 0usize;
    let mut launched: Vec<String> = Vec::new();
    let mut pending: Vec<Placement> = Vec::new();
    for p in &l.windows {
        match match_window(p, &wins, &used) {
            Some(i) => {
                used.insert(wins[i].id);
                if place(&wins[i], p, glaze.as_deref()).await {
                    moved += 1;
                }
            }
            None => {
                if launched.contains(&p.app) || launch_app(ctx, p).await {
                    if !launched.contains(&p.app) {
                        launched.push(p.app.clone());
                    }
                    pending.push(p.clone());
                }
            }
        }
    }

    // 3. focus
    let focus_ws = l.focus.clone().filter(|f| glaze.is_some() && safe_ws(f));
    match &focus_ws {
        Some(ws) => {
            let _ = apps::glaze_focus(ws).await;
        }
        None => {
            if let Some(i) = l.windows.iter().find(|p| p.focused).and_then(|p| match_window(p, &wins, &HashSet::new())) {
                let id = wins[i].id;
                let _ = blocking(move || platform::window_action(id, WindowAction::Focus)).await;
            }
        }
    }

    // 4. launched apps take a moment to show a window: place them once they're up.
    if !pending.is_empty() {
        let known: HashSet<i64> = wins.iter().map(|w| w.id).collect();
        tokio::spawn(async move {
            for delay in [4u64, 6] {
                tokio::time::sleep(Duration::from_secs(delay)).await;
                let Ok(now) = apps::windows().await else { return };
                let fresh: Vec<WindowInfo> = now.into_iter().filter(|w| !known.contains(&w.id)).collect();
                let glaze = glaze_state().await;
                let mut used = HashSet::new();
                let mut rest = Vec::new();
                for p in pending {
                    match match_window(&p, &fresh, &used) {
                        Some(i) => {
                            used.insert(fresh[i].id);
                            place(&fresh[i], &p, glaze.as_deref()).await;
                        }
                        None => rest.push(p),
                    }
                }
                pending = rest;
                if pending.is_empty() {
                    break;
                }
            }
            if let Some(ws) = focus_ws {
                let _ = apps::glaze_focus(&ws).await;
            }
            apps::poke();
        });
    }
    apps::poke();
    ctx.timeline().info("apps", format!("Restored layout {}", l.name));
    Ok(json!({ "ok": true, "id": l.id, "launched": launched, "moved": moved, "closed": closed }))
}

// ------------------------------------------------------------------------------------ routes

async fn get_layouts(State(ctx): State<Ctx>) -> Json<Value> {
    let list = with_layouts(&ctx, |l| (l.iter().map(out).collect::<Vec<_>>(), false));
    Json(json!({ "layouts": list }))
}

async fn post_layout(State(ctx): State<Ctx>, Json(b): Json<SaveBody>) -> ApiResult<Json<Value>> {
    Ok(Json(out(&save(&ctx, b).await?)))
}

async fn patch_layout(State(ctx): State<Ctx>, Path(id): Path<String>, Json(b): Json<SaveBody>) -> ApiResult<Json<Value>> {
    let l = with_layouts(&ctx, |list| {
        let Some(l) = list.iter_mut().find(|x| x.id == id) else { return (None, false) };
        if let Some(n) = b.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
            l.name = n.chars().take(64).collect();
        }
        if let Some(i) = b.icon.filter(|i| !i.is_empty() && i.len() <= 32) {
            l.icon = i;
        }
        if let Some(c) = b.close {
            l.close = clean_close(c);
        }
        l.summary = summarize(&l.windows, &l.close);
        (Some(l.clone()), true)
    })
    .ok_or_else(|| ApiError::NotFound("Layout not found".into()))?;
    Ok(Json(out(&l)))
}

async fn delete_layout(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let removed = with_layouts(&ctx, |list| {
        let n = list.len();
        list.retain(|x| x.id != id);
        (list.len() != n, list.len() != n)
    });
    if !removed {
        return Err(ApiError::NotFound("Layout not found".into()));
    }
    Ok(Json(json!({ "ok": true })))
}

async fn post_restore(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    Ok(Json(restore(&ctx, &id).await?))
}

pub fn start(ctx: &Ctx) {
    let supported = cfg!(any(windows, target_os = "macos"));
    ctx.set_cap("layouts", supported);
    // Window rectangles are only saved/restored on Windows (macOS: launch/close/focus only).
    ctx.set_cap("layouts_placement", cfg!(windows));
    if !supported {
        return;
    }
    let a = ctx.actions();
    a.register(spec("layouts.list", "List saved window layouts"), |c, _a| async move {
        Ok(json!({ "layouts": with_layouts(&c, |l| (l.iter().map(out).collect::<Vec<_>>(), false)) }))
    });
    // Restoring can close apps (they get a normal close request, so unsaved work prompts).
    a.register(
        spec("layouts.restore", "Restore a saved window layout (launches, moves and closes apps)").args(json!({ "id": "layout id or name" })).danger(),
        |c, a: Value| async move {
            let id = a.get("id").or(a.get("name")).and_then(|x| x.as_str()).ok_or_else(|| ApiError::bad("id required"))?.to_string();
            restore(&c, &id).await
        },
    );
}

pub fn routes() -> ModRouter {
    Router::new()
        .route("/layouts", get(get_layouts).post(post_layout))
        .route("/layouts/{id}", patch(patch_layout).delete(delete_layout))
        .route("/layouts/{id}/restore", post(post_restore))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mon(index: usize, x: i32, w: u32) -> Monitor {
        Monitor { index, name: String::new(), x, y: 0, width: w, height: 1080, primary: index == 0 }
    }
    fn win(id: i64, app: &str, exe: &str) -> WindowInfo {
        WindowInfo { id, title: String::new(), app: app.into(), exe: exe.into(), pid: 1, focused: false, minimized: false, maximized: false, icon_url: String::new() }
    }
    fn pl(app: &str, exe: &str, ws: Option<&str>, monitor: usize) -> Placement {
        Placement { app: app.into(), exe: exe.into(), workspace: ws.map(String::from), monitor, rect: None, focused: false }
    }

    #[test]
    fn monitors() {
        let m = [mon(0, 0, 1920), mon(1, 1920, 2560)];
        let r = |x, width| WindowRect { x, y: 100, width, height: 500, maximized: false };
        assert_eq!(monitor_for(&r(100, 800), &m), 0);
        assert_eq!(monitor_for(&r(1800, 1000), &m), 1); // centre at 2300
        assert_eq!(monitor_for(&r(-3000, 800), &m), 0); // off-screen left → nearest
        assert_eq!(monitor_for(&r(9000, 800), &m), 1);
        assert_eq!(monitor_for(&r(0, 800), &[]), 0);
    }

    #[test]
    fn ids_and_summary() {
        assert_eq!(make_id("My Work!", 36 * 36 + 1), "my-work-101");
        assert_eq!(make_id("  ", 0), "layout-000");
        assert_eq!(make_id("Ünïcode 2", 35), "n-code-2-00z");
        let ws = [pl("Code", "", Some("1"), 0), pl("Chrome", "", Some("2"), 1), pl("Slack", "", Some("2"), 1)];
        assert_eq!(summarize(&ws, &[]), "3 windows across 2 workspaces");
        assert_eq!(summarize(&[pl("A", "", None, 0), pl("B", "", None, 1)], &["Steam".into()]), "2 windows on 2 displays · closes Steam");
        assert_eq!(summarize(&[pl("A", "", None, 0)], &[]), "1 window");
    }

    #[test]
    fn matching() {
        let wins = [win(1, "Code", "C:\\a\\Code.exe"), win(2, "Code", "C:\\a\\Code.exe"), win(3, "Google Chrome", "C:\\c\\chrome.exe")];
        let mut used = HashSet::new();
        let p = pl("Visual Studio Code", "c:\\a\\code.exe", None, 0);
        assert_eq!(match_window(&p, &wins, &used), Some(0));
        used.insert(1);
        assert_eq!(match_window(&p, &wins, &used), Some(1));
        assert_eq!(match_window(&pl("google chrome", "", None, 0), &wins, &used), Some(2));
        assert_eq!(match_window(&pl("Slack", "", None, 0), &wins, &used), None);
        assert!(is_app(&wins[2], "chrome"));
        assert!(is_app(&wins[2], "chrome.exe"));
        assert!(is_app(&wins[2], "Google Chrome"));
        assert!(!is_app(&wins[2], ""));
        assert!(!is_app(&wins[0], "chrome"));
    }

    #[test]
    fn output_shape_and_glaze_tree() {
        let l = Layout {
            id: "w".into(),
            name: "Work".into(),
            icon: "briefcase".into(),
            summary: String::new(),
            windows: vec![pl("Code", "", Some("1"), 0), pl("Code", "", Some("1"), 0), pl("Notes", "", None, 1)],
            close: vec!["Steam".into()],
            focus: None,
            created_ms: 0,
        };
        let v = out(&l);
        assert_eq!(v["apps"], json!(["Code", "Notes"]));
        assert_eq!(v["focus"], "Desktop");
        assert_eq!(v["windows"][2], json!({"app": "Notes", "workspace": "Desktop", "monitor": 1}));
        assert_eq!(v["close"], json!(["Steam"]));

        let g = json!({"workspaces": [
            {"name": "1", "hasFocus": false, "children": [{"type": "window", "handle": 10, "id": "ab-1"}]},
            {"name": "2", "hasFocus": true, "children": [{"type": "split", "children": [{"type": "window", "handle": 20, "id": "cd-2"}]}]}
        ]});
        assert_eq!(glaze_windows(&g), vec![(10, "ab-1".into(), "1".into()), (20, "cd-2".into(), "2".into())]);
        assert_eq!(focused_workspace(&g).as_deref(), Some("2"));
        assert!(safe_container_id("0f8e-AB12"));
        assert!(!safe_container_id("x; rm"));
    }

    #[test]
    fn close_list_cleaning() {
        assert_eq!(clean_close(vec![" Steam ".into(), "steam".into(), "".into(), "Figma".into()]), vec!["Steam".to_string(), "Figma".to_string()]);
    }
}
