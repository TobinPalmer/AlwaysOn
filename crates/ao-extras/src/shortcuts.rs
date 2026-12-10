//! Shortcuts: named one-tap sequences of actions with an icon and colour. Persisted in
//! `<data>/extras/shortcuts.json`; topic `shortcuts`.
use crate::steps::{self, failure_detail, run_steps, step, RunResult, Step};
use ao_core::actions::spec;
use ao_core::timeline::Level;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{Path, Query, State};
use axum::routing::{get, post, put};
use axum::Json;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Shortcut {
    #[serde(default)]
    pub id: String,
    pub name: String,
    /// Lucide icon name (e.g. `clapperboard`).
    #[serde(default = "default_icon")]
    pub icon: String,
    /// CSS colour (`#7c3aed`).
    #[serde(default = "default_color")]
    pub color: String,
    #[serde(default)]
    pub actions: Vec<Step>,
    /// Sort position in the grid.
    #[serde(default)]
    pub order: i64,
    #[serde(default)]
    pub created_ms: i64,
    #[serde(default)]
    pub updated_ms: i64,
    #[serde(default)]
    pub last_run_ms: Option<i64>,
    #[serde(default)]
    pub last_result: Option<RunResult>,
    /// Computed: true when any step is a dangerous action (running needs `confirm: true`).
    #[serde(default)]
    pub dangerous: bool,
}

fn default_icon() -> String {
    "zap".into()
}
fn default_color() -> String {
    "#6366f1".into()
}

fn sc(id: &str, name: &str, icon: &str, color: &str, order: i64, actions: Vec<Step>) -> Shortcut {
    Shortcut {
        id: id.into(),
        name: name.into(),
        icon: icon.into(),
        color: color.into(),
        actions,
        order,
        created_ms: 0,
        updated_ms: 0,
        last_run_ms: None,
        last_result: None,
        dangerous: false,
    }
}

pub fn defaults() -> Vec<Shortcut> {
    vec![
        sc(
            "movie",
            "Movie mode",
            "clapperboard",
            "#e11d48",
            0,
            vec![
                step("audio.set_volume", json!({"value": 0.4})),
                step("display.set_brightness", json!({"value": 0.3})),
                step("perf.set_mode", json!({"mode": "silent"})),
            ],
        ),
        sc("leaving", "Leaving", "door-open", "#f59e0b", 1, vec![step("media.pause", json!({})), step("power.lock", json!({}))]),
        sc(
            "work",
            "Work",
            "briefcase",
            "#0ea5e9",
            2,
            vec![step("perf.set_mode", json!({"mode": "balanced"})), step("desktop.open_url", json!({"url": "https://calendar.notion.so"}))],
        ),
        sc("gaming", "Gaming", "gamepad-2", "#22c55e", 3, vec![step("miner.stop", json!({})), step("perf.set_mode", json!({"mode": "turbo"}))]),
    ]
}

struct St {
    list: Mutex<Vec<Shortcut>>,
    file: PathBuf,
    /// Run history per shortcut, oldest first (last RUNS_KEEP), `<data>/extras/shortcut_runs.json`.
    runs: Mutex<HashMap<String, Vec<RunResult>>>,
    runs_file: PathBuf,
}

/// Runs kept per shortcut.
const RUNS_KEEP: usize = 50;

fn record_run(s: &St, id: &str, r: &RunResult) {
    let all = {
        let mut m = s.runs.lock();
        let v = m.entry(id.to_string()).or_default();
        v.push(r.clone());
        if v.len() > RUNS_KEEP {
            let extra = v.len() - RUNS_KEEP;
            v.drain(..extra);
        }
        m.clone()
    };
    if let Err(e) = steps::save_json(&s.runs_file, &all) {
        tracing::warn!("shortcuts: saving run history failed: {e}");
    }
}

static STATE: OnceLock<Arc<St>> = OnceLock::new();

fn st() -> ApiResult<&'static Arc<St>> {
    STATE.get().ok_or_else(|| ApiError::unsupported("shortcuts not started"))
}

fn annotate(ctx: &Ctx, list: &mut [Shortcut]) {
    for s in list.iter_mut() {
        s.dangerous = !steps::dangerous_steps(ctx, &s.actions).is_empty();
    }
    list.sort_by_key(|s| s.order);
}

fn save_and_publish(ctx: &Ctx, s: &St) {
    let list = {
        let mut l = s.list.lock();
        annotate(ctx, &mut l);
        l.clone()
    };
    if let Err(e) = steps::save_json(&s.file, &list) {
        tracing::warn!("shortcuts: save failed: {e}");
    }
    ctx.hub().publish("shortcuts", json!({"shortcuts": list, "updated_ms": now_ms()}));
}

fn validate(ctx: &Ctx, s: &Shortcut) -> ApiResult<()> {
    if s.name.trim().is_empty() {
        return Err(ApiError::bad("name is required"));
    }
    if s.actions.is_empty() {
        return Err(ApiError::bad("at least one action is required"));
    }
    let unknown = steps::unknown_steps(ctx, &s.actions);
    if !unknown.is_empty() {
        return Err(ApiError::bad(format!("unknown action(s): {}", unknown.join(", "))));
    }
    if s.actions.iter().any(|a| a.action == "shortcut.run") {
        return Err(ApiError::bad("shortcuts cannot run other shortcuts"));
    }
    Ok(())
}

/// Run a shortcut and wait for the result. `inputs` = answers for its ask-at-run arguments
/// (`{"<step index>": {arg: value}}`).
pub async fn run(ctx: &Ctx, id: &str, confirm: bool, via: &str, inputs: Option<&Value>) -> ApiResult<RunResult> {
    let s = st()?;
    let sh = s.list.lock().iter().find(|x| x.id == id).cloned().ok_or_else(|| ApiError::NotFound(format!("shortcut {id}")))?;
    let danger = steps::dangerous_steps(ctx, &sh.actions);
    if !danger.is_empty() && !confirm {
        return Err(ApiError::bad(format!("\"{}\" runs dangerous actions ({}); pass confirm: true", sh.name, danger.join(", "))));
    }
    let actions = match inputs {
        Some(i) => steps::apply_inputs(&sh.actions, i).map_err(ApiError::bad)?,
        None => sh.actions.clone(),
    };
    let r = run_steps(ctx, &actions, true, via, &["shortcut.run"]).await;
    record_run(s, id, &r);
    if let Some(x) = s.list.lock().iter_mut().find(|x| x.id == id) {
        x.last_run_ms = Some(r.ts);
        x.last_result = Some(r.clone());
    }
    let (lvl, title) = if r.ok { (Level::Success, format!("Shortcut \"{}\" ran", sh.name)) } else { (Level::Error, format!("Shortcut \"{}\" failed", sh.name)) };
    ctx.timeline().push("shortcuts", lvl, title, failure_detail(&r));
    save_and_publish(ctx, s);
    Ok(r)
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/shortcuts", get(h_list).post(h_create))
        .route("/shortcuts/order", put(h_order))
        .route("/shortcuts/{id}", get(h_get).put(h_update).delete(h_delete))
        .route("/shortcuts/{id}/run", post(h_run))
        .route("/shortcuts/{id}/runs", get(h_runs))
}

#[derive(Deserialize)]
struct RunsQuery {
    limit: Option<usize>,
}

/// `GET /shortcuts/{id}/runs?limit=` → `{runs}` newest first (default 10, max 50).
async fn h_runs(Path(id): Path<String>, Query(q): Query<RunsQuery>) -> ApiResult<Json<Value>> {
    let s = st()?;
    let last = s.list.lock().iter().find(|a| a.id == id).map(|a| a.last_result.clone()).ok_or_else(|| ApiError::NotFound(format!("shortcut {id}")))?;
    let limit = q.limit.unwrap_or(10).clamp(1, RUNS_KEEP);
    let runs: Vec<RunResult> = match s.runs.lock().get(&id) {
        Some(v) => v.iter().rev().take(limit).cloned().collect(),
        None => last.into_iter().collect(),
    };
    Ok(Json(json!({ "runs": runs })))
}

async fn h_list(State(_ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(json!({"shortcuts": *st()?.list.lock()})))
}

async fn h_get(State(_ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Shortcut>> {
    st()?.list.lock().iter().find(|a| a.id == id).cloned().map(Json).ok_or_else(|| ApiError::NotFound(format!("shortcut {id}")))
}

async fn h_create(State(ctx): State<Ctx>, Json(body): Json<Value>) -> ApiResult<Json<Shortcut>> {
    create(&ctx, body).map(Json)
}

/// Validate and store a new shortcut from JSON (`POST /shortcuts`, action `shortcuts.create`).
pub fn create(ctx: &Ctx, body: Value) -> ApiResult<Shortcut> {
    let s = st()?;
    let mut sh: Shortcut = serde_json::from_value(body).map_err(|e| ApiError::bad(format!("invalid shortcut: {e}")))?;
    validate(ctx, &sh)?;
    sh.id = uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
    sh.created_ms = now_ms();
    sh.updated_ms = sh.created_ms;
    sh.last_run_ms = None;
    sh.last_result = None;
    if sh.order == 0 {
        sh.order = s.list.lock().iter().map(|x| x.order).max().unwrap_or(0) + 1;
    }
    s.list.lock().push(sh.clone());
    ctx.timeline().info("shortcuts", format!("Shortcut \"{}\" created", sh.name));
    save_and_publish(ctx, s);
    Ok(sh)
}

async fn h_update(State(ctx): State<Ctx>, Path(id): Path<String>, Json(patch): Json<Value>) -> ApiResult<Json<Shortcut>> {
    let s = st()?;
    let cur = s.list.lock().iter().find(|a| a.id == id).cloned().ok_or_else(|| ApiError::NotFound(format!("shortcut {id}")))?;
    let mut v = serde_json::to_value(&cur).map_err(ApiError::internal)?;
    steps::merge(&mut v, &patch);
    let mut sh: Shortcut = serde_json::from_value(v).map_err(|e| ApiError::bad(format!("invalid shortcut: {e}")))?;
    sh.id = cur.id.clone();
    sh.created_ms = cur.created_ms;
    sh.last_run_ms = cur.last_run_ms;
    sh.last_result = cur.last_result.clone();
    sh.updated_ms = now_ms();
    validate(&ctx, &sh)?;
    if let Some(x) = s.list.lock().iter_mut().find(|x| x.id == id) {
        *x = sh.clone();
    }
    save_and_publish(&ctx, s);
    Ok(Json(sh))
}

#[derive(Deserialize)]
struct OrderReq {
    ids: Vec<String>,
}

async fn h_order(State(ctx): State<Ctx>, Json(r): Json<OrderReq>) -> ApiResult<Json<Value>> {
    let s = st()?;
    {
        let mut l = s.list.lock();
        for x in l.iter_mut() {
            if let Some(i) = r.ids.iter().position(|id| *id == x.id) {
                x.order = i as i64;
            } else {
                x.order += r.ids.len() as i64;
            }
        }
    }
    save_and_publish(&ctx, s);
    Ok(Json(json!({"ok": true})))
}

async fn h_delete(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let s = st()?;
    let removed = {
        let mut l = s.list.lock();
        let n = l.len();
        l.retain(|a| a.id != id);
        n != l.len()
    };
    if !removed {
        return Err(ApiError::NotFound(format!("shortcut {id}")));
    }
    let all = {
        let mut m = s.runs.lock();
        m.remove(&id);
        m.clone()
    };
    let _ = steps::save_json(&s.runs_file, &all);
    save_and_publish(&ctx, s);
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize, Default)]
struct RunReq {
    #[serde(default)]
    confirm: bool,
    /// Ask-at-run answers: `{"<step index>": {arg: value}}`.
    #[serde(default)]
    inputs: Option<Value>,
}

async fn h_run(State(ctx): State<Ctx>, Path(id): Path<String>, body: Option<Json<RunReq>>) -> ApiResult<Json<RunResult>> {
    let b = body.map(|b| b.0).unwrap_or_default();
    Ok(Json(run(&ctx, &id, b.confirm, "manual", b.inputs.as_ref()).await?))
}

pub fn start(ctx: &Ctx) {
    let file = ctx.paths().sub("extras").join("shortcuts.json");
    let list: Vec<Shortcut> = match std::fs::read_to_string(&file) {
        Ok(t) => serde_json::from_str(&t).unwrap_or_else(|e| {
            tracing::warn!("shortcuts.json unreadable ({e}); using defaults");
            let _ = std::fs::copy(&file, file.with_extension("json.bad"));
            defaults()
        }),
        Err(_) => {
            let now = now_ms();
            defaults()
                .into_iter()
                .map(|mut s| {
                    s.created_ms = now;
                    s.updated_ms = now;
                    s
                })
                .collect()
        }
    };
    let runs_file = file.with_file_name("shortcut_runs.json");
    let mut runs: HashMap<String, Vec<RunResult>> = std::fs::read_to_string(&runs_file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    // seed from last_result so history isn't empty after upgrading
    for sh in &list {
        if let (Some(r), false) = (&sh.last_result, runs.contains_key(&sh.id)) {
            runs.insert(sh.id.clone(), vec![r.clone()]);
        }
    }
    let s = Arc::new(St { list: Mutex::new(list), file, runs: Mutex::new(runs), runs_file });
    if STATE.set(s.clone()).is_err() {
        return;
    }
    ctx.set_cap("shortcuts", true);
    ctx.actions().register(
        spec("shortcut.run", "Run a shortcut").args(json!({"id": "shortcut id", "confirm": "bool, required for shortcuts with dangerous steps", "inputs": "optional {\"<step index>\": {arg: value}} for ask-at-run arguments"})),
        |ctx, a: Value| async move {
            let id = a["id"].as_str().ok_or_else(|| ApiError::bad("id is required"))?.to_string();
            let inputs = a.get("inputs").filter(|v| !v.is_null()).cloned();
            let r = run(&ctx, &id, a["confirm"].as_bool().unwrap_or(false), "action", inputs.as_ref()).await?;
            serde_json::to_value(r).map_err(ApiError::internal)
        },
    );
    ctx.actions().register(
        spec("shortcuts.create", "Create a one-tap shortcut")
            .args(json!({"name": "string", "icon": "lucide icon name (optional)", "color": "#rrggbb (optional)", "actions": "[{action, args}]"})),
        |ctx, body: Value| async move {
            let sh = create(&ctx, body)?;
            serde_json::to_value(sh).map_err(ApiError::internal)
        },
    );
    // other modules register their actions concurrently; publish once they've had a moment so the
    // `dangerous` flags are right.
    let ctx = ctx.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        save_and_publish(&ctx, s.as_ref());
    });
}
