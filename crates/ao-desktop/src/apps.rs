//! Start-menu apps (list / icon / launch), top-level windows (list / focus / close / …),
//! and GlazeWM workspaces (best-effort via its IPC at ws://127.0.0.1:6123). Topic `windows`.

use crate::platform::{self, WindowAction, WindowInfo};
use crate::util::{blocking, url_encode};
use ao_core::actions::spec;
use ao_core::{cmd, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures::{SinkExt, StreamExt};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::sync::Notify;

// ------------------------------------------------------------------------------------ apps

#[derive(Clone, Serialize)]
pub struct App {
    pub id: String,
    pub name: String,
    pub icon_url: String,
}

static APPS: Mutex<Option<(Instant, Vec<App>)>> = Mutex::new(None);
static ICONS: OnceLock<Mutex<HashMap<String, bytes::Bytes>>> = OnceLock::new();
static POKE: OnceLock<Notify> = OnceLock::new();

pub(crate) fn poke() {
    POKE.get_or_init(Notify::new).notify_one();
}

/// macOS: `.app` bundles from the Applications folders; `id` is the bundle path.
#[cfg(target_os = "macos")]
async fn apps(refresh: bool) -> ApiResult<Vec<App>> {
    if !refresh {
        if let Some((t, list)) = APPS.lock().as_ref() {
            if t.elapsed() < Duration::from_secs(600) {
                return Ok(list.clone());
            }
        }
    }
    let found = blocking(|| Ok(platform::installed_apps())).await?;
    let list: Vec<App> = found.into_iter().map(|(id, name)| App { icon_url: format!("/api/v1/apps/icon?id={}", url_encode(&id)), id, name }).collect();
    *APPS.lock() = Some((Instant::now(), list.clone()));
    Ok(list)
}

#[cfg(not(target_os = "macos"))]
async fn apps(refresh: bool) -> ApiResult<Vec<App>> {
    if !cfg!(windows) {
        return Err(ApiError::unsupported("apps"));
    }
    if !refresh {
        if let Some((t, list)) = APPS.lock().as_ref() {
            if t.elapsed() < Duration::from_secs(600) {
                return Ok(list.clone());
            }
        }
    }
    let o = cmd::powershell(
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress",
        Duration::from_secs(30),
    )
    .await;
    if !o.ok() {
        return Err(ApiError::internal(format!("Get-StartApps failed: {}", o.stderr.trim())));
    }
    let v: Value = serde_json::from_str(o.stdout.trim()).unwrap_or(Value::Null);
    let items = match v {
        Value::Array(a) => a,
        Value::Object(_) => vec![v],
        _ => vec![],
    };
    let mut list: Vec<App> = items
        .iter()
        .filter_map(|i| {
            let id = i.get("AppID")?.as_str()?.to_string();
            let name = i.get("Name")?.as_str()?.to_string();
            if id.is_empty() || name.is_empty() {
                return None;
            }
            Some(App { icon_url: format!("/api/v1/apps/icon?id={}", url_encode(&id)), id, name })
        })
        .collect();
    list.sort_by_key(|a| a.name.to_lowercase());
    list.dedup_by(|a, b| a.id == b.id);
    *APPS.lock() = Some((Instant::now(), list.clone()));
    Ok(list)
}

/// Exact (case-insensitive) → prefix → substring match.
pub(crate) fn fuzzy<'a, T>(items: &'a [T], q: &str, keys: impl Fn(&T) -> Vec<String>) -> Option<&'a T> {
    let q = q.trim().to_lowercase();
    if q.is_empty() {
        return None;
    }
    let lower = |t: &T| keys(t).into_iter().map(|k| k.to_lowercase()).collect::<Vec<_>>();
    items
        .iter()
        .find(|t| lower(t).contains(&q))
        .or_else(|| items.iter().find(|t| lower(t).iter().any(|k| k.starts_with(&q))))
        .or_else(|| items.iter().find(|t| lower(t).iter().any(|k| k.contains(&q))))
}

pub(crate) async fn launch(ctx: &Ctx, id: Option<&str>, name: Option<&str>) -> ApiResult<App> {
    let list = apps(false).await?;
    let app = match (id, name) {
        (Some(id), _) => list.iter().find(|a| a.id == id).cloned(),
        (None, Some(n)) => fuzzy(&list, n, |a| vec![a.name.clone()]).cloned(),
        _ => return Err(ApiError::bad("id or name required")),
    };
    let app = match app {
        Some(a) => a,
        None if id.is_some() => {
            // Maybe installed since we cached the list.
            let list = apps(true).await?;
            list.into_iter().find(|a| Some(a.id.as_str()) == id).ok_or_else(|| ApiError::NotFound("unknown app id".into()))?
        }
        None => return Err(ApiError::NotFound(format!("no app matching '{}'", name.unwrap_or_default()))),
    };
    // explorer.exe hands the launch to the (non-elevated) shell.
    #[cfg(not(target_os = "macos"))]
    let target = format!("shell:AppsFolder\\{}", app.id);
    #[cfg(not(target_os = "macos"))]
    let _ = cmd::run("explorer.exe", &[&target], Duration::from_secs(10)).await;
    // LaunchServices opens (or activates) the bundle as the logged-in user.
    #[cfg(target_os = "macos")]
    let _ = cmd::run("open", &[&app.id], Duration::from_secs(10)).await;
    ctx.timeline().info("apps", format!("Launched {}", app.name));
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        poke();
    });
    Ok(app)
}

#[derive(Deserialize)]
struct AppsQuery {
    refresh: Option<String>,
}

async fn get_apps(Query(q): Query<AppsQuery>) -> ApiResult<Json<Value>> {
    let refresh = q.refresh.map(|r| r != "0" && r != "false").unwrap_or(false);
    Ok(Json(json!({ "apps": apps(refresh).await? })))
}

#[derive(Deserialize)]
struct IconQuery {
    id: Option<String>,
    pid: Option<u32>,
    size: Option<i32>,
}

fn png_response(b: bytes::Bytes) -> Response {
    ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "private, max-age=86400")], b).into_response()
}

async fn cached_icon(key: String, parsing_name: String, size: i32) -> ApiResult<Response> {
    let cache = ICONS.get_or_init(Default::default);
    if let Some(b) = cache.lock().get(&key) {
        return Ok(png_response(b.clone()));
    }
    let png: bytes::Bytes = blocking(move || platform::icon_png(&parsing_name, size)).await?.into();
    let mut c = cache.lock();
    if c.len() > 500 {
        c.clear();
    }
    c.insert(key, png.clone());
    Ok(png_response(png))
}

async fn get_app_icon(Query(q): Query<IconQuery>) -> ApiResult<Response> {
    let id = q.id.ok_or_else(|| ApiError::bad("id required"))?;
    if id.contains(['\0', '\n']) || id.len() > 512 {
        return Err(ApiError::bad("bad id"));
    }
    let size = q.size.unwrap_or(64).clamp(16, 256);
    cached_icon(format!("app:{id}:{size}"), format!("shell:AppsFolder\\{id}"), size).await
}

async fn get_window_icon(Query(q): Query<IconQuery>) -> ApiResult<Response> {
    let pid = q.pid.ok_or_else(|| ApiError::bad("pid required"))?;
    let size = q.size.unwrap_or(48).clamp(16, 256);
    let exe = blocking(move || platform::exe_for_pid(pid).ok_or_else(|| ApiError::NotFound("process not found".into()))).await?;
    cached_icon(format!("exe:{exe}:{size}"), exe, size).await
}

#[derive(Deserialize)]
struct LaunchBody {
    id: Option<String>,
    name: Option<String>,
}

async fn post_launch(State(ctx): State<Ctx>, Json(b): Json<LaunchBody>) -> ApiResult<Json<Value>> {
    let app = launch(&ctx, b.id.as_deref(), b.name.as_deref()).await?;
    Ok(Json(json!({ "ok": true, "app": app })))
}

// ------------------------------------------------------------------------------------ windows

pub(crate) async fn windows() -> ApiResult<Vec<WindowInfo>> {
    blocking(platform::list_windows).await
}

fn parse_action(s: &str) -> ApiResult<WindowAction> {
    Ok(match s {
        "focus" => WindowAction::Focus,
        "close" => WindowAction::Close,
        "minimize" => WindowAction::Minimize,
        "maximize" => WindowAction::Maximize,
        "restore" => WindowAction::Restore,
        _ => return Err(ApiError::bad("action must be focus|close|minimize|maximize|restore")),
    })
}

/// `{id}` or `{query|title|app}` (fuzzy over app + title) → (window id, currently minimized).
async fn resolve_window(a: &Value) -> ApiResult<(i64, bool)> {
    if let Some(id) = a.get("id").and_then(|x| x.as_i64()) {
        // Unknown ids still go through (the platform call reports 404 for dead windows).
        let list = windows().await.unwrap_or_default();
        return Ok((id, list.iter().find(|w| w.id == id).is_some_and(|w| w.minimized)));
    }
    let list = windows().await?;
    let q = a.get("query").or(a.get("title")).or(a.get("app")).and_then(|x| x.as_str()).ok_or_else(|| ApiError::bad("id or query required"))?;
    fuzzy(&list, q, |w| vec![w.app.clone(), w.title.clone()]).map(|w| (w.id, w.minimized)).ok_or_else(|| ApiError::NotFound(format!("no window matching '{q}'")))
}

async fn window_action(ctx: &Ctx, id: i64, action: WindowAction) -> ApiResult<()> {
    blocking(move || platform::window_action(id, action)).await?;
    if matches!(action, WindowAction::Close) {
        ctx.timeline().info("windows", "Closed a window from phone");
    }
    poke();
    Ok(())
}

async fn get_windows() -> ApiResult<Json<Value>> {
    let (w, g) = tokio::join!(windows(), glaze_workspaces());
    Ok(Json(json!({ "windows": with_workspace(w?, g.as_ref().ok()), "workspaces": g.as_ref().ok(), "glazewm": g.is_ok() })))
}

async fn post_window_action(State(ctx): State<Ctx>, Path((id, action)): Path<(i64, String)>) -> ApiResult<Json<Value>> {
    window_action(&ctx, id, parse_action(&action)?).await?;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------------------------ GlazeWM

#[derive(Serialize, Clone, PartialEq)]
pub struct Workspace {
    pub name: String,
    pub display_name: Option<String>,
    pub focused: bool,
    pub displayed: bool,
    pub window_count: usize,
    /// HWNDs of the windows on this workspace (used to tag `windows[].workspace`).
    #[serde(skip)]
    pub handles: Vec<i64>,
}

fn collect_handles(v: &Value, out: &mut Vec<i64>) {
    for ch in v.get("children").and_then(|c| c.as_array()).into_iter().flatten() {
        if ch.get("type").and_then(|t| t.as_str()) == Some("window") {
            if let Some(h) = ch.get("handle").and_then(|h| h.as_i64()) {
                out.push(h);
            }
        } else {
            collect_handles(ch, out);
        }
    }
}

/// Windows as JSON, each with `workspace`: the GlazeWM workspace name it lives on (null when
/// GlazeWM isn't running or doesn't manage the window).
fn with_workspace(wins: Vec<WindowInfo>, ws: Option<&Vec<Workspace>>) -> Value {
    Value::Array(
        wins.into_iter()
            .map(|w| {
                let name = ws.and_then(|ws| ws.iter().find(|x| x.handles.contains(&w.id)).map(|x| x.name.clone()));
                let mut v = serde_json::to_value(&w).unwrap_or(Value::Null);
                if let Some(o) = v.as_object_mut() {
                    o.insert("workspace".into(), json!(name));
                }
                v
            })
            .collect(),
    )
}

const GLAZE_URL: &str = "ws://127.0.0.1:6123";

pub(crate) async fn glaze_request(message: &str) -> ApiResult<Value> {
    let fut = async {
        let (mut ws, _) = tokio_tungstenite::connect_async(GLAZE_URL).await.map_err(|e| ApiError::unsupported(format!("glazewm: {e}")))?;
        ws.send(tokio_tungstenite::tungstenite::Message::Text(message.to_string().into())).await.map_err(|e| ApiError::internal(e.to_string()))?;
        while let Some(m) = ws.next().await {
            let m = m.map_err(|e| ApiError::internal(e.to_string()))?;
            if let tokio_tungstenite::tungstenite::Message::Text(t) = m {
                let v: Value = serde_json::from_str(t.as_str()).unwrap_or(Value::Null);
                if v.get("messageType").and_then(|x| x.as_str()) == Some("client_response") {
                    let _ = ws.close(None).await;
                    if v.get("success").and_then(|x| x.as_bool()) == Some(false) {
                        let err = v.get("error").and_then(|x| x.as_str()).unwrap_or("glazewm error");
                        return Err(ApiError::bad(err.to_string()));
                    }
                    return Ok(v.get("data").cloned().unwrap_or(Value::Null));
                }
            }
        }
        Err(ApiError::internal("glazewm closed connection"))
    };
    tokio::time::timeout(Duration::from_millis(1500), fut).await.map_err(|_| ApiError::unsupported("glazewm: timeout"))?
}

fn count_windows(v: &Value) -> usize {
    v.get("children")
        .and_then(|c| c.as_array())
        .map(|c| c.iter().map(|ch| if ch.get("type").and_then(|t| t.as_str()) == Some("window") { 1 } else { count_windows(ch) }).sum())
        .unwrap_or(0)
}

async fn glaze_workspaces() -> ApiResult<Vec<Workspace>> {
    if !cfg!(windows) {
        return Err(ApiError::unsupported("glazewm"));
    }
    let data = glaze_request("query workspaces").await?;
    let list = data.get("workspaces").and_then(|w| w.as_array()).cloned().unwrap_or_default();
    Ok(list
        .iter()
        .map(|w| Workspace {
            name: w.get("name").and_then(|x| x.as_str()).unwrap_or_default().to_string(),
            display_name: w.get("displayName").and_then(|x| x.as_str()).map(String::from),
            focused: w.get("hasFocus").and_then(|x| x.as_bool()).unwrap_or(false),
            displayed: w.get("isDisplayed").and_then(|x| x.as_bool()).unwrap_or(false),
            window_count: count_windows(w),
            handles: {
                let mut h = Vec::new();
                collect_handles(w, &mut h);
                h
            },
        })
        .collect())
}

pub(crate) async fn glaze_focus(name: &str) -> ApiResult<()> {
    if name.is_empty() || name.len() > 64 || !name.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.')) {
        return Err(ApiError::bad("invalid workspace name"));
    }
    glaze_request(&format!("command focus --workspace {name}")).await?;
    poke();
    Ok(())
}

#[derive(Deserialize)]
struct WsBody {
    name: String,
}

async fn post_glaze_workspace(Json(b): Json<WsBody>) -> ApiResult<Json<Value>> {
    glaze_focus(&b.name).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn get_glaze() -> ApiResult<Json<Value>> {
    Ok(Json(json!({ "workspaces": glaze_workspaces().await? })))
}

// ------------------------------------------------------------------------------------ topic

async fn publish_loop(ctx: Ctx) {
    let notify = POKE.get_or_init(Notify::new);
    let mut last: Option<Value> = None;
    let mut glaze_cap: Option<bool> = None;
    loop {
        let (w, g) = tokio::join!(windows(), glaze_workspaces());
        if let Err(ApiError::Unsupported(_)) = w {
            return;
        }
        let ok = g.is_ok();
        if glaze_cap != Some(ok) {
            ctx.set_cap("glazewm", ok);
            glaze_cap = Some(ok);
        }
        let g = g.ok();
        let v = json!({ "windows": with_workspace(w.unwrap_or_default(), g.as_ref()), "workspaces": g, "glazewm": ok });
        if last.as_ref() != Some(&v) {
            ctx.hub().publish("windows", &v);
            last = Some(v);
        }
        let wait = if ctx.hub().receiver_count() > 0 { Duration::from_secs(3) } else { Duration::from_secs(30) };
        let _ = tokio::time::timeout(wait, notify.notified()).await;
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("apps", cfg!(any(windows, target_os = "macos")));
    ctx.set_cap("windows", cfg!(any(windows, target_os = "macos")));
    ctx.set_cap("glazewm", false);
    if cfg!(any(windows, target_os = "macos")) {
        tokio::spawn(publish_loop(ctx.clone()));
        // Warm the app list in the background.
        tokio::spawn(async {
            let _ = apps(false).await;
        });
    }

    let a = ctx.actions();
    a.register(spec("apps.launch", "Launch an app on the computer").args(json!({ "id": "AppID (optional)", "name": "app name, fuzzy" })), |c, a: Value| async move {
        let app = launch(&c, a.get("id").and_then(|x| x.as_str()), a.get("name").and_then(|x| x.as_str())).await?;
        Ok(json!({ "ok": true, "app": app }))
    });
    a.register(spec("apps.list", "List installed apps"), |_c, _a| async move { Ok(json!({ "apps": apps(false).await? })) });
    a.register(spec("windows.list", "List open windows"), |_c, _a| async move { Ok(json!({ "windows": windows().await? })) });
    a.register(
        spec("windows.focus", "Bring a window to the front").args(json!({ "id": "window id (optional)", "query": "title or app, fuzzy" })),
        |c, a: Value| async move {
            let id = resolve_window(&a).await?.0;
            window_action(&c, id, WindowAction::Focus).await?;
            Ok(json!({ "ok": true, "id": id }))
        },
    );
    a.register(
        spec("windows.restore", "Un-minimize a window and bring it to the front").args(json!({ "id": "window id (optional)", "query": "title or app, fuzzy" })),
        |c, a: Value| async move {
            let (id, minimized) = resolve_window(&a).await?;
            if minimized {
                window_action(&c, id, WindowAction::Restore).await?;
            }
            window_action(&c, id, WindowAction::Focus).await?;
            Ok(json!({ "ok": true, "id": id, "restored": minimized }))
        },
    );
    a.register(spec("windows.close", "Close a window").args(json!({ "id": "window id" })).danger(), |c, a: Value| async move {
        let id = a.get("id").and_then(|x| x.as_i64()).ok_or_else(|| ApiError::bad("id required"))?;
        window_action(&c, id, WindowAction::Close).await?;
        Ok(json!({ "ok": true }))
    });
    a.register(spec("glazewm.focus_workspace", "Switch GlazeWM workspace").args(json!({ "name": "workspace name" })), |_c, a: Value| async move {
        let n = a.get("name").and_then(|x| x.as_str().map(String::from).or_else(|| x.as_i64().map(|i| i.to_string()))).ok_or_else(|| ApiError::bad("name required"))?;
        glaze_focus(&n).await?;
        Ok(json!({ "ok": true }))
    });
}

pub fn routes() -> ModRouter {
    Router::new()
        .route("/apps", get(get_apps))
        .route("/apps/icon", get(get_app_icon))
        .route("/apps/launch", post(post_launch))
        .route("/windows", get(get_windows))
        .route("/windows/icon", get(get_window_icon))
        .route("/windows/{id}/{action}", post(post_window_action))
        .route("/glazewm", get(get_glaze))
        .route("/glazewm/workspace", post(post_glaze_workspace))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glaze_handles() {
        let ws = json!({"type": "workspace", "name": "1", "children": [
            {"type": "window", "handle": 131330},
            {"type": "split", "children": [{"type": "window", "handle": 65800}, {"type": "window"}]}
        ]});
        let mut h = Vec::new();
        collect_handles(&ws, &mut h);
        assert_eq!(h, vec![131330, 65800]);
        assert_eq!(count_windows(&ws), 3);
    }
}
