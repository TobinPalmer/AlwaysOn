//! AI quota usage (topic `usage.ai`): Codex rate limits from the user's local Codex session logs
//! (same source as Zebar's codex-usage.ps1) and Antigravity/Gemini/Claude quota via the official
//! `agy usage --json` CLI. The separate CLIProxyAPI controls use its local management interface.
mod cliproxy;
pub use cliproxy::resolve_cpx_account;
use ao_core::actions::spec;
use ao_core::{cmd, now_ms, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct UsageConfig {
    pub enabled: bool,
    pub interval_min: u64,
    /// Extra Codex sessions directories to scan (default: `~/.codex/sessions`).
    pub codex_dirs: Vec<String>,
    /// Path to the `agy` binary. Default: `agy` on PATH, else `~/.local/bin/agy` inside WSL.
    pub agy_path: Option<String>,
}

impl Default for UsageConfig {
    fn default() -> Self {
        Self { enabled: true, interval_min: 10, codex_dirs: vec![], agy_path: None }
    }
}

// ---------------------------------------------------------------- codex

fn codex_dirs(c: &UsageConfig) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = c.codex_dirs.iter().map(PathBuf::from).collect();
    if let Some(h) = dirs::home_dir() {
        v.push(h.join(".codex").join("sessions"));
    }
    if let Ok(p) = std::env::var("USERPROFILE") {
        v.push(Path::new(&p).join(".codex").join("sessions"));
    }
    if ao_core::os::is_wsl() {
        if let Ok(rd) = std::fs::read_dir("/mnt/c/Users") {
            for e in rd.flatten() {
                let p = e.path().join(".codex").join("sessions");
                if p.is_dir() {
                    v.push(p);
                }
            }
        }
    }
    v.sort();
    v.dedup();
    v.into_iter().filter(|p| p.is_dir()).collect()
}

fn collect_jsonl(dir: &Path, out: &mut Vec<(std::time::SystemTime, PathBuf)>, depth: usize) {
    if depth > 6 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(md) = e.metadata() else { continue };
        if md.is_dir() {
            collect_jsonl(&p, out, depth + 1);
        } else if p.extension().is_some_and(|x| x == "jsonl") {
            if let Ok(m) = md.modified() {
                out.push((m, p));
            }
        }
    }
}

fn read_tail(p: &Path, max: u64) -> Option<String> {
    let mut f = std::fs::File::open(p).ok()?;
    let len = f.metadata().ok()?.len();
    if len > max {
        f.seek(SeekFrom::Start(len - max)).ok()?;
    }
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

/// Extract the newest `rate_limits` object from a Codex session log tail.
pub fn parse_codex_tail(text: &str) -> Option<Value> {
    for line in text.lines().rev() {
        if !line.contains("\"used_percent\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let rl = &v["payload"]["rate_limits"];
        if rl.is_object() && (rl["primary"].is_object() || rl["secondary"].is_object()) {
            let mut out = rl.clone();
            out["timestamp"] = v["timestamp"].clone();
            return Some(out);
        }
    }
    None
}

fn window_json(w: &Value) -> Value {
    let resets = w["resets_at"].as_i64();
    json!({
        "used_percent": w["used_percent"].as_f64(),
        "window_minutes": w["window_minutes"].as_i64(),
        "resets_at_ms": resets.map(|s| s * 1000),
    })
}

/// Normalize: `hourly` = the smallest window (5 h), `weekly` = the largest.
pub fn codex_summary(rl: &Value) -> Value {
    let mut wins: Vec<&Value> = ["primary", "secondary"].iter().map(|k| &rl[*k]).filter(|w| w.is_object()).collect();
    wins.sort_by_key(|w| w["window_minutes"].as_i64().unwrap_or(0));
    let short = wins.first().map(|w| window_json(w));
    let long = if wins.len() > 1 { wins.last().map(|w| window_json(w)) } else { None };
    let mut out = json!({
        "available": true,
        "hourly": short,
        "weekly": long,
        "plan": rl["plan_type"],
        "limit_reached": rl["rate_limit_reached_type"],
        "as_of": rl["timestamp"],
    });
    if let Some(c) = rl.get("credits").filter(|c| c.is_object()) {
        out["credits"] = c.clone();
    }
    out
}

async fn codex(c: &UsageConfig) -> Value {
    let dirs = codex_dirs(c);
    let r = tokio::task::spawn_blocking(move || {
        let mut files = Vec::new();
        for d in &dirs {
            collect_jsonl(d, &mut files, 0);
        }
        files.sort_by_key(|f| std::cmp::Reverse(f.0));
        for (_, f) in files.iter().take(30) {
            if let Some(rl) = read_tail(f, 2 * 1024 * 1024).as_deref().and_then(parse_codex_tail) {
                return Some(codex_summary(&rl));
            }
        }
        None
    })
    .await
    .ok()
    .flatten();
    r.unwrap_or_else(|| json!({"available": false}))
}

// ---------------------------------------------------------------- antigravity

fn pool_of(id: &str, name: &str) -> &'static str {
    let l = format!("{id} {name}").to_lowercase();
    if l.contains("claude") || l.contains("gpt") {
        "claude_gpt"
    } else if l.contains("flash") {
        "gemini_flash"
    } else {
        "gemini_pro"
    }
}

/// Turn `agy usage --json` output into `{available, groups, pools}`.
pub fn parse_agy(v: &Value) -> Option<Value> {
    if v["command"]["data"]["groups"].is_null() {
        if let Some(tsv) = v["response"].as_str() {
            return parse_agy(&agy_tsv_to_json(tsv));
        }
    }
    let data = &v["command"]["data"];
    let groups = data["groups"].as_array()?;
    let mut pools: std::collections::BTreeMap<&str, (f64, Vec<String>, Option<Value>)> = Default::default();
    let now = now_ms();
    let reset_ms = |r: &Option<Value>| -> Option<i64> {
        match r.as_ref()? {
            Value::String(t) => ao_core::reltime::parse_reset_ms(t, now),
            Value::Number(n) => ao_core::reltime::parse_reset_ms(&n.to_string(), now),
            _ => None,
        }
    };
    let groups: Vec<Value> = groups
        .iter()
        .map(|g| {
            let buckets: Vec<Value> = g["buckets"]
                .as_array()
                .map(|b| b.as_slice())
                .unwrap_or(&[])
                .iter()
                .map(|b| {
                    let rem = b["remaining_fraction"].as_f64().unwrap_or(1.0).clamp(0.0, 1.0);
                    let id = b["id"].as_str().unwrap_or_default();
                    let name = b["name"].as_str().unwrap_or(id);
                    let reset = ["reset_time", "resets_at", "reset_at"].iter().find_map(|k| b.get(*k).filter(|x| !x.is_null()).cloned());
                    let e = pools.entry(pool_of(id, name)).or_insert((1.0, vec![], None));
                    if rem < e.0 || e.1.is_empty() {
                        e.0 = e.0.min(rem);
                        e.2 = reset.clone().or(e.2.take());
                    }
                    e.1.push(name.to_string());
                    json!({"id": id, "name": name, "remaining_pct": (rem * 1000.0).round() / 10.0, "used_pct": ((1.0 - rem) * 1000.0).round() / 10.0, "reset_ms": reset_ms(&reset), "reset": reset})
                })
                .collect();
            json!({"name": g["name"], "description": g["description"], "buckets": buckets})
        })
        .collect();
    let pools: serde_json::Map<String, Value> = pools
        .into_iter()
        .map(|(k, (rem, models, reset))| {
            (k.to_string(), json!({"remaining_pct": (rem * 1000.0).round() / 10.0, "used_pct": ((1.0 - rem) * 1000.0).round() / 10.0, "models": models.len(), "reset_ms": reset_ms(&reset), "reset": reset}))
        })
        .collect();
    Some(json!({"available": true, "description": data["description"], "groups": groups, "pools": pools}))
}

/// Some `agy` builds answer `usage --json` with `{"status","response"}` where `response` is a TSV
/// table: `group \t model name \t remaining% \t reset`. Normalise it to the structured shape.
fn agy_tsv_to_json(tsv: &str) -> Value {
    let mut groups: Vec<(String, Vec<Value>)> = vec![];
    for line in tsv.lines() {
        let cols: Vec<&str> = line.split('\t').map(str::trim).collect();
        if cols.len() < 3 || cols[1].is_empty() {
            continue;
        }
        let Ok(pct) = cols[2].trim_end_matches('%').trim().parse::<f64>() else { continue };
        let name = cols[1];
        let id: String = name
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '.' { c } else { '-' })
            .collect::<String>()
            .split('-')
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("-");
        let reset = cols.get(3).filter(|s| !s.is_empty()).map(|s| Value::String(s.to_string())).unwrap_or(Value::Null);
        let b = json!({"id": id, "name": name, "remaining_fraction": pct / 100.0, "reset_time": reset});
        match groups.iter_mut().find(|(g, _)| g == cols[0]) {
            Some((_, v)) => v.push(b),
            None => groups.push((cols[0].to_string(), vec![b])),
        }
    }
    let groups: Vec<Value> = groups.into_iter().map(|(name, buckets)| json!({"name": name, "buckets": buckets})).collect();
    json!({"command": {"data": {"groups": groups}}})
}

async fn agy(ctx: &Ctx, c: &UsageConfig) -> Value {
    let t = Duration::from_secs(60);
    let out = if let Some(p) = &c.agy_path {
        cmd::run(p, &["usage", "--json"], t).await
    } else if cmd::which("agy") {
        cmd::run_cmd(host_cmd("agy", &["usage", "--json"]), t).await
    } else if cfg!(windows) && ctx.config().wsl.enabled {
        cmd::linux(ctx, "PATH=\"$HOME/.local/bin:$PATH\" agy usage --json", false, t).await
    } else if let Some(h) = dirs::home_dir().map(|h| h.join(".local/bin/agy")).filter(|p| p.is_file()) {
        cmd::run(&h.to_string_lossy(), &["usage", "--json"], t).await
    } else {
        return json!({"available": false, "error": "agy CLI not found"});
    };
    if !out.ok() {
        return json!({"available": false, "error": format!("agy usage failed ({}): {}", out.code, out.stderr.trim())});
    }
    // agy may print log lines before the JSON document
    let text = out.stdout.trim();
    let start = text.find('{').unwrap_or(0);
    match serde_json::from_str::<Value>(&text[start..]).ok().as_ref().and_then(parse_agy) {
        Some(v) => v,
        None => json!({"available": false, "error": "unexpected agy usage output"}),
    }
}

fn host_cmd(prog: &str, args: &[&str]) -> tokio::process::Command {
    if cfg!(windows) {
        // agy may be a .cmd shim on Windows
        let mut c = cmd::command("cmd.exe");
        c.arg("/D").arg("/C").arg(prog).args(args);
        c
    } else {
        let mut c = cmd::command(prog);
        c.args(args);
        c
    }
}

// ---------------------------------------------------------------- topic

pub async fn refresh(ctx: &Ctx) -> Value {
    let c: UsageConfig = ctx.module_config("usage");
    let (codex, ag) = tokio::join!(codex(&c), agy(ctx, &c));
    let pool = |k: &str| ag["pools"][k].clone();
    let v = json!({
        "codex": codex,
        "antigravity": ag,
        "gemini": pool("gemini_pro"),
        "gemini_flash": pool("gemini_flash"),
        "claude": pool("claude_gpt"),
        "updated_ms": now_ms(),
    });
    ctx.hub().publish("usage.ai", &v);
    v
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/usage/ai", get(h_get))
        .route("/usage/ai/refresh", post(h_refresh))
        .route("/usage/codex/accounts", get(cliproxy::accounts))
        .route("/usage/codex/ping", post(cliproxy::ping))
        .route("/usage/codex/reconnect", post(cliproxy::reconnect))
}

async fn h_get(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    if let Some(v) = ctx.hub().latest("usage.ai") {
        return Ok(Json((*v).clone()));
    }
    Ok(Json(refresh(&ctx).await))
}

async fn h_refresh(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(refresh(&ctx).await))
}

pub fn start(ctx: &Ctx) {
    let c: UsageConfig = ctx.module_config("usage");
    ctx.set_cap("usage", c.enabled);
    if !c.enabled {
        return;
    }
    ctx.actions().register(spec("usage.refresh", "Refresh AI quota usage (Codex, Gemini, Claude)"), |ctx, _| async move { Ok(refresh(&ctx).await) });
    let ctx = ctx.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(10)).await;
        loop {
            let v = refresh(&ctx).await;
            // warn once per crossing when a quota is nearly exhausted
            check_low(&ctx, &v);
            let mins = ctx.module_config::<UsageConfig>("usage").interval_min.max(2);
            tokio::time::sleep(Duration::from_secs(mins * 60)).await;
        }
    });
}

fn check_low(ctx: &Ctx, v: &Value) {
    use parking_lot::Mutex;
    use std::collections::HashSet;
    use std::sync::OnceLock;
    static WARNED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let warned = WARNED.get_or_init(Default::default);
    let mut items: Vec<(String, f64)> = vec![];
    for (k, label) in [("hourly", "Codex 5-hour"), ("weekly", "Codex weekly")] {
        if let Some(p) = v["codex"][k]["used_percent"].as_f64() {
            items.push((label.into(), p));
        }
    }
    for (k, label) in [("gemini", "Gemini Pro"), ("gemini_flash", "Gemini Flash"), ("claude", "Claude/GPT")] {
        if let Some(p) = v[k]["used_pct"].as_f64() {
            items.push((format!("Antigravity {label}"), p));
        }
    }
    let mut w = warned.lock();
    for (label, used) in items {
        if used >= 90.0 {
            if w.insert(label.clone()) {
                let title = format!("{label} quota {used:.0}% used");
                ctx.timeline().warn("usage", title.clone());
                ctx.hub().emit("alert", json!({"level": "warning", "title": title, "body": "AI quota nearly exhausted", "source": "usage"}));
            }
        } else if used < 80.0 {
            w.remove(&label);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_line() {
        let tail = r#"{"timestamp":"2026-12-09T23:15:00.451Z","type":"event_msg","payload":{"type":"token_count","info":{},"rate_limits":{"limit_id":"codex","primary":{"used_percent":3.0,"window_minutes":300,"resets_at":1796875008},"secondary":{"used_percent":94.0,"window_minutes":10080,"resets_at":1796888800},"plan_type":"plus"}}}
{"timestamp":"x","type":"response_item","payload":{"type":"message"}}"#;
        let rl = parse_codex_tail(tail).unwrap();
        let s = codex_summary(&rl);
        assert_eq!(s["hourly"]["used_percent"], 3.0);
        assert_eq!(s["weekly"]["window_minutes"], 10080);
        assert_eq!(s["weekly"]["resets_at_ms"], 1796888800000i64);
        assert_eq!(s["plan"], "plus");
    }

    #[test]
    fn agy_json() {
        let v: Value = serde_json::from_str(r#"{"status":"SUCCESS","command":{"name":"usage","data":{"description":"d","groups":[{"name":"All Models","description":"x","buckets":[
            {"id":"gemini-4-carbon-medium","name":"Gemini 4 Carbon (Medium)","remaining_fraction":0.75},
            {"id":"gemini-3.8-flash-low","name":"Gemini 3.8 Flash (Low)","remaining_fraction":1},
            {"id":"claude-opus","name":"Claude Opus 5.5 (Max)","remaining_fraction":0.2}]}]}}}"#)
        .unwrap();
        let p = parse_agy(&v).unwrap();
        assert_eq!(p["pools"]["gemini_pro"]["used_pct"], 25.0);
        assert_eq!(p["pools"]["gemini_flash"]["used_pct"], 0.0);
        assert_eq!(p["pools"]["claude_gpt"]["remaining_pct"], 20.0);
        assert_eq!(p["groups"][0]["buckets"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn agy_tsv_response() {
        let v = json!({"status": "SUCCESS", "response": "All Models\tGemini 4 Carbon (Medium)\t75%\t\nAll Models\tGemini 3.8 Flash (Low)\t100%\t\nAll Models\tClaude Opus 5.5 (Max)\t20%\tin 3h\n"});
        let p = parse_agy(&v).unwrap();
        assert_eq!(p["pools"]["gemini_pro"]["used_pct"], 25.0);
        assert_eq!(p["pools"]["claude_gpt"]["remaining_pct"], 20.0);
        assert_eq!(p["groups"][0]["buckets"][0]["id"], "gemini-4-carbon-medium");
        assert_eq!(p["groups"][0]["buckets"][2]["reset"], "in 3h");
        let ms = p["groups"][0]["buckets"][2]["reset_ms"].as_i64().unwrap();
        assert!((ms - now_ms() - 3 * 3_600_000).abs() < 60_000);
        assert!(p["groups"][0]["buckets"][0]["reset_ms"].is_null());
    }
}
