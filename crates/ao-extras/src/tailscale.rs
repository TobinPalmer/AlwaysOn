//! Tailscale status and control through the `tailscale` CLI (same binary on every OS).
//! `GET /vpn/tailscale` reshapes `tailscale status --json`; up/down/exit-node shell out to
//! `tailscale up|down|set`. Cap `tailscale` = the CLI was found.
use crate::revert::{self, Undo};
use ao_core::actions::spec;
use ao_core::cmd;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::{DefaultBodyLimit, Multipart, Query, State};
use axum::routing::{get, post};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::io::AsyncWriteExt;

/// Path of the tailscale CLI, if installed.
fn binary() -> Option<String> {
    if cmd::which("tailscale") {
        return Some("tailscale".into());
    }
    let candidates: &[&str] = if cfg!(windows) {
        &[r"C:\Program Files\Tailscale\tailscale.exe", r"C:\Program Files (x86)\Tailscale\tailscale.exe"]
    } else if cfg!(target_os = "macos") {
        &["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"]
    } else {
        &["/usr/bin/tailscale", "/usr/sbin/tailscale", "/usr/local/bin/tailscale"]
    };
    candidates.iter().find(|p| std::path::Path::new(p).is_file()).map(|p| p.to_string())
}

fn not_installed() -> Value {
    json!({
        "installed": false,
        "backend_state": "NoState",
        "tailnet": "",
        "user": "",
        "magic_dns": false,
        "self": {"name": "", "os": "", "ip": "", "dns": ""},
        "exit_node_id": null,
        "peers": [],
    })
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

/// Short device name: first label of the MagicDNS name, else HostName.
fn short_name(n: &Value) -> String {
    let dns = s(n, "DNSName");
    let first = dns.split('.').next().unwrap_or("");
    if first.is_empty() {
        s(n, "HostName")
    } else {
        first.to_string()
    }
}

fn first_ip(n: &Value) -> String {
    // Prefer the IPv4 (100.x) address.
    let ips: Vec<&str> = n.get("TailscaleIPs").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    ips.iter().find(|ip| ip.contains('.')).or(ips.first()).map(|s| s.to_string()).unwrap_or_default()
}

fn os_name(n: &Value) -> String {
    let os = s(n, "OS");
    match os.as_str() {
        "iOS" | "tvOS" => os,
        _ => os.to_ascii_lowercase(),
    }
}

fn strs(n: &Value, k: &str) -> Vec<String> {
    n.get(k).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default()
}

/// RFC 3339 field → epoch ms (Go's zero time and missing → None).
fn ts_ms(n: &Value, k: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(n.get(k)?.as_str()?).ok().map(|d| d.timestamp_millis()).filter(|t| *t > 0)
}

/// Node key expiry; None = expiry disabled (tagged nodes / "Disable key expiry").
fn key_expiry(n: &Value) -> Option<i64> {
    if n.get("KeyExpiryDisabled").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    ts_ms(n, "KeyExpiry")
}

/// `tailscale serve status --json` → `[{url, target, funnel}]` (what this PC shares via Serve / Funnel).
pub fn parse_serve(v: &Value) -> Vec<Value> {
    let funnel = |hp: &str| v["AllowFunnel"][hp].as_bool().unwrap_or(false);
    let mut out = Vec::new();
    if let Some(web) = v["Web"].as_object() {
        for (hp, site) in web {
            let base = match hp.strip_suffix(":443") {
                Some(h) => format!("https://{h}"),
                None => format!("https://{hp}"),
            };
            if let Some(handlers) = site["Handlers"].as_object() {
                for (path, h) in handlers {
                    let target = h["Proxy"].as_str().or(h["Path"].as_str()).map(String::from).unwrap_or_else(|| if h.get("Text").is_some() { "text".into() } else { String::new() });
                    let url = if path == "/" { base.clone() } else { format!("{base}{path}") };
                    out.push(json!({"url": url, "target": target, "funnel": funnel(hp)}));
                }
            }
        }
    }
    if let Some(tcp) = v["TCP"].as_object() {
        for (port, t) in tcp {
            if let Some(fwd) = t["TCPForward"].as_str() {
                out.push(json!({"url": format!(":{port}"), "target": format!("tcp://{fwd}"), "funnel": false}));
            }
        }
    }
    out
}

/// Reshape `tailscale status --json` into the PWA's `TailscaleStatus`.
pub fn parse_status(v: &Value, now: i64) -> Value {
    let me = v.get("Self").cloned().unwrap_or(Value::Null);
    let tailnet = v.get("CurrentTailnet").cloned().unwrap_or(Value::Null);
    let user_id = me.get("UserID").map(|u| u.to_string()).unwrap_or_default();
    let user = v.get("User").and_then(|u| u.get(&user_id)).map(|u| s(u, "LoginName")).unwrap_or_default();
    let running = s(v, "BackendState") == "Running";
    let mut exit_node_id: Option<String> = v.get("ExitNodeStatus").map(|e| s(e, "ID")).filter(|s| !s.is_empty());
    let mut peers: Vec<Value> = v
        .get("Peer")
        .and_then(Value::as_object)
        .map(|m| {
            m.values()
                .map(|p| {
                    let id = s(p, "ID");
                    let online = running && p.get("Online").and_then(Value::as_bool).unwrap_or(false);
                    let is_exit = p.get("ExitNode").and_then(Value::as_bool).unwrap_or(false);
                    if is_exit && exit_node_id.is_none() {
                        exit_node_id = Some(id.clone());
                    }
                    let last_seen = chrono::DateTime::parse_from_rfc3339(&s(p, "LastSeen")).map(|d| d.timestamp_millis()).ok().filter(|t| *t > 0).unwrap_or(0);
                    let relay = s(p, "Relay");
                    let direct = !s(p, "CurAddr").is_empty();
                    json!({
                        "id": id,
                        "name": short_name(p),
                        "dns": s(p, "DNSName").trim_end_matches('.'),
                        "os": os_name(p),
                        "ip": first_ip(p),
                        "online": online,
                        "last_seen_ms": if online { now } else { last_seen },
                        "relay": if online && !direct && !relay.is_empty() { Some(relay) } else { None },
                        "exit_node_option": p.get("ExitNodeOption").and_then(Value::as_bool).unwrap_or(false),
                        "is_exit_node": is_exit,
                        "rx_bytes": p.get("RxBytes").and_then(Value::as_u64).unwrap_or(0),
                        "tx_bytes": p.get("TxBytes").and_then(Value::as_u64).unwrap_or(0),
                        "addrs": strs(p, "Addrs"),
                        "key_expiry_ms": key_expiry(p),
                        "created_ms": ts_ms(p, "Created"),
                        "tags": strs(p, "Tags"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    peers.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    json!({
        "installed": true,
        "backend_state": s(v, "BackendState"),
        "tailnet": s(&tailnet, "Name"),
        "user": user,
        "magic_dns": tailnet.get("MagicDNSEnabled").and_then(Value::as_bool).unwrap_or(false),
        "self": {
            "name": short_name(&me),
            "os": os_name(&me),
            "ip": first_ip(&me),
            "dns": s(&me, "DNSName").trim_end_matches('.'),
            "key_expiry_ms": key_expiry(&me),
        },
        "exit_node_id": exit_node_id,
        "peers": peers,
    })
}

async fn raw_status(bin: &str) -> ApiResult<Value> {
    let out = cmd::run(bin, &["status", "--json"], Duration::from_secs(8)).await;
    // `status` exits 1 when stopped but still prints JSON.
    serde_json::from_str::<Value>(out.stdout.trim()).map_err(|_| {
        let msg = if out.stderr.trim().is_empty() { "tailscale status failed".to_string() } else { out.stderr.trim().to_string() };
        ApiError::Internal(anyhow::anyhow!(msg))
    })
}

pub async fn status() -> ApiResult<Value> {
    let Some(bin) = binary() else {
        return Ok(not_installed());
    };
    let mut v = parse_status(&raw_status(&bin).await?, now_ms());
    if v["backend_state"] == "Running" {
        let out = cmd::run(&bin, &["serve", "status", "--json"], Duration::from_secs(6)).await;
        // prints nothing (or "No serve config") when Serve isn't configured
        v["serve"] = match serde_json::from_str::<Value>(out.stdout.trim()) {
            Ok(j) => json!(parse_serve(&j)),
            Err(_) if out.ok() => json!([]),
            Err(_) => Value::Null,
        };
    } else {
        v["serve"] = json!([]);
    }
    Ok(v)
}

fn need_bin() -> ApiResult<String> {
    binary().ok_or_else(|| ApiError::Conflict("Tailscale isn't installed on this PC".into()))
}

fn cli_err(out: &cmd::Output, what: &str) -> ApiError {
    let msg = out.stderr.lines().chain(out.stdout.lines()).map(str::trim).find(|l| !l.is_empty()).unwrap_or("").to_string();
    if msg.is_empty() {
        ApiError::Conflict(format!("tailscale {what} failed (exit {})", out.code))
    } else {
        ApiError::Conflict(msg)
    }
}

pub async fn set_running(ctx: &Ctx, on: bool) -> ApiResult<Value> {
    let bin = need_bin()?;
    let cur = parse_status(&raw_status(&bin).await?, now_ms());
    if on && cur["backend_state"] == "NeedsLogin" {
        return Err(ApiError::Conflict("Sign in to Tailscale on the PC first".into()));
    }
    let args: &[&str] = if on { &["up"] } else { &["down"] };
    let out = cmd::run(&bin, args, Duration::from_secs(25)).await;
    if !out.ok() {
        return Err(cli_err(&out, args[0]));
    }
    ctx.timeline().info("vpn", if on { "Tailscale turned on" } else { "Tailscale turned off" });
    // Give the backend a moment to settle before reporting.
    for _ in 0..10 {
        let v = status().await?;
        if (v["backend_state"] == "Running") == on {
            return Ok(v);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    status().await
}

/// `id` = peer stable ID (or name/IP); None clears the exit node.
pub async fn set_exit_node(ctx: &Ctx, id: Option<String>) -> ApiResult<Value> {
    let bin = need_bin()?;
    let cur = parse_status(&raw_status(&bin).await?, now_ms());
    if cur["backend_state"] != "Running" {
        return Err(ApiError::Conflict("Turn Tailscale on first".into()));
    }
    let target = match id.as_deref().filter(|s| !s.is_empty()) {
        None => None,
        Some(want) => {
            let peer = cur["peers"]
                .as_array()
                .and_then(|a| a.iter().find(|p| p["id"] == want || p["name"] == want || p["ip"] == want))
                .ok_or_else(|| ApiError::NotFound("Device not found".into()))?;
            if !(peer["exit_node_option"].as_bool() == Some(true) && peer["online"].as_bool() == Some(true)) {
                return Err(ApiError::Conflict("That device can’t be used as an exit node right now".into()));
            }
            Some((peer["ip"].as_str().unwrap_or("").to_string(), peer["name"].as_str().unwrap_or("").to_string()))
        }
    };
    let flag = format!("--exit-node={}", target.as_ref().map(|t| t.0.as_str()).unwrap_or(""));
    let out = cmd::run(&bin, &["set", &flag], Duration::from_secs(20)).await;
    if !out.ok() {
        return Err(cli_err(&out, "set"));
    }
    ctx.timeline().info(
        "vpn",
        match &target {
            Some((_, name)) => format!("Tailscale exit node: {name}"),
            None => "Tailscale exit node turned off".into(),
        },
    );
    status().await
}

/// The last `pong` line of `tailscale ping` → `{latency_ms, path, relay, endpoint}`; None = no reply.
pub fn parse_ping(out: &str) -> Option<Value> {
    let line = out.lines().rev().find(|l| l.trim_start().starts_with("pong from "))?;
    let (_, rest) = line.split_once(" via ")?;
    let (via, ms) = rest.rsplit_once(" in ")?;
    let ms: f64 = ms.trim().trim_end_matches("ms").trim().parse().ok()?;
    let via = via.trim();
    let (path, relay, endpoint) = match via.strip_prefix("DERP(").and_then(|r| r.strip_suffix(')')) {
        Some(region) => ("derp", Some(region.to_string()), None),
        None => ("direct", None, Some(via.to_string())),
    };
    Some(json!({"latency_ms": ms.round() as i64, "path": path, "relay": relay, "endpoint": endpoint}))
}

fn find_peer<'a>(cur: &'a Value, want: &str) -> ApiResult<&'a Value> {
    cur["peers"]
        .as_array()
        .and_then(|a| a.iter().find(|p| p["id"] == want || p["name"] == want || p["ip"] == want || p["dns"] == want))
        .ok_or_else(|| ApiError::NotFound("Unknown device".into()))
}

/// `tailscale ping` (stops early once a direct path is up) → `TsPing`.
pub async fn ping(id: &str) -> ApiResult<Value> {
    let bin = need_bin()?;
    let cur = parse_status(&raw_status(&bin).await?, now_ms());
    let peer = find_peer(&cur, id)?;
    if cur["backend_state"] != "Running" {
        return Err(ApiError::Conflict("Turn Tailscale on first".into()));
    }
    let ip = peer["ip"].as_str().unwrap_or("").to_string();
    let mut r = json!({"id": peer["id"], "ip": ip, "latency_ms": null, "path": "timeout", "relay": null, "endpoint": null});
    if peer["online"].as_bool() == Some(true) && !ip.is_empty() {
        let out = cmd::run(&bin, &["ping", "-c", "5", "--timeout", "3s", &ip], Duration::from_secs(25)).await;
        if let Some(p) = parse_ping(&out.stdout) {
            for k in ["latency_ms", "path", "relay", "endpoint"] {
                r[k] = p[k].clone();
            }
        }
    }
    Ok(r)
}

/// The login URL `tailscale login` prints ("To authenticate, visit: https://login.tailscale.com/a/…").
pub fn parse_auth_url(line: &str) -> Option<String> {
    line.split_whitespace().find(|w| w.starts_with("https://") && w.contains("/a/")).map(|w| w.trim_end_matches(['.', ',']).to_string())
}

/// One `tailscale login` at a time; it keeps running (up to 10 min) until the user approves the URL.
static LOGIN: parking_lot::Mutex<Option<(i64, Option<String>)>> = parking_lot::Mutex::new(None);

pub async fn login(ctx: &Ctx) -> ApiResult<Value> {
    let bin = need_bin()?;
    let cur = parse_status(&raw_status(&bin).await?, now_ms());
    let state = cur["backend_state"].as_str().unwrap_or("");
    if state == "Running" || state == "Stopped" || state == "Starting" {
        return Ok(json!({"auth_url": null, "done": true}));
    }
    if let Some((_, Some(url))) = LOGIN.lock().as_ref() {
        return Ok(json!({"auth_url": url}));
    }
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    *LOGIN.lock() = Some((now_ms(), None));
    let ctx2 = ctx.clone();
    tokio::spawn(async move {
        let mut tx = Some(tx);
        let mut c = cmd::command(&bin);
        c.arg("login");
        let run = cmd::stream_lines(c, |line, _| {
            if let Some(url) = parse_auth_url(line) {
                if let Some(l) = LOGIN.lock().as_mut() {
                    l.1 = Some(url.clone());
                }
                if let Some(tx) = tx.take() {
                    let _ = tx.send(url);
                }
            }
        });
        let code = tokio::time::timeout(Duration::from_secs(600), run).await;
        *LOGIN.lock() = None;
        if let Ok(Ok(0)) = code {
            ctx2.timeline().info("vpn", "Signed in to Tailscale");
        }
    });
    match tokio::time::timeout(Duration::from_secs(20), rx).await {
        Ok(Ok(url)) => Ok(json!({"auth_url": url})),
        _ => {
            // signed in without a URL (e.g. remembered auth), or the CLI failed
            let v = status().await?;
            match v["backend_state"].as_str() {
                Some("Running") | Some("Stopped") | Some("Starting") => Ok(json!({"auth_url": null, "done": true})),
                _ => Err(ApiError::Conflict("tailscale login didn't print a sign-in URL; sign in from the Tailscale app on the PC".into())),
            }
        }
    }
}

#[derive(Deserialize)]
struct PeerQuery {
    peer: Option<String>,
}

/// `POST /vpn/tailscale/taildrop?peer=` multipart → `tailscale file cp <files> <peer-ip>:`.
async fn h_taildrop(State(ctx): State<Ctx>, Query(q): Query<PeerQuery>, mut mp: Multipart) -> ApiResult<Json<Value>> {
    let bin = need_bin()?;
    let want = q.peer.filter(|p| !p.is_empty()).ok_or_else(|| ApiError::bad("peer is required"))?;
    let cur = parse_status(&raw_status(&bin).await?, now_ms());
    let peer = find_peer(&cur, &want)?.clone();
    let name = peer["name"].as_str().unwrap_or("device").to_string();
    if cur["backend_state"] != "Running" || peer["online"].as_bool() != Some(true) {
        return Err(ApiError::Conflict(format!("{name} is offline — Taildrop needs both devices online")));
    }
    let dir = ctx.paths().sub("extras").join(format!("taildrop-{}", now_ms()));
    std::fs::create_dir_all(&dir).map_err(ApiError::internal)?;
    let res = async {
        let mut files = Vec::new();
        let mut paths = Vec::new();
        while let Some(mut field) = mp.next_field().await.map_err(|e| ApiError::bad(format!("multipart: {e}")))? {
            let Some(raw) = field.file_name().map(String::from) else { continue };
            let base = raw.rsplit(['/', '\\']).next().unwrap_or(&raw).trim().to_string();
            if base.is_empty() || base == "." || base == ".." || base.chars().any(|c| c.is_control() || r#"<>:"|?*"#.contains(c)) {
                return Err(ApiError::bad(format!("bad file name: {raw}")));
            }
            let path = dir.join(&base);
            let mut f = tokio::fs::File::create(&path).await.map_err(ApiError::internal)?;
            let mut size = 0u64;
            while let Some(chunk) = field.chunk().await.map_err(|e| ApiError::bad(format!("upload interrupted: {e}")))? {
                size += chunk.len() as u64;
                f.write_all(&chunk).await.map_err(ApiError::internal)?;
            }
            f.flush().await.map_err(ApiError::internal)?;
            files.push(json!({"name": base, "size": size}));
            paths.push(path.to_string_lossy().to_string());
        }
        if paths.is_empty() {
            return Err(ApiError::bad("no files in upload"));
        }
        let target = format!("{}:", peer["ip"].as_str().unwrap_or(&name));
        let mut args: Vec<&str> = vec!["file", "cp"];
        args.extend(paths.iter().map(String::as_str));
        args.push(&target);
        let out = cmd::run(&bin, &args, Duration::from_secs(600)).await;
        if !out.ok() {
            return Err(cli_err(&out, "file cp"));
        }
        Ok(files)
    }
    .await;
    let _ = std::fs::remove_dir_all(&dir);
    let files = res?;
    ctx.timeline().info("vpn", format!("Taildrop: sent {} file{} to {name}", files.len(), if files.len() == 1 { "" } else { "s" }));
    Ok(Json(json!({"ok": true, "peer": name, "files": files})))
}

#[derive(Deserialize, Default)]
struct ExitReq {
    #[serde(default)]
    id: Option<String>,
    /// Lockout guard: put the previous exit node back unless kept in time.
    #[serde(default)]
    revert_after_s: Option<f64>,
}

#[derive(Deserialize, Default)]
struct GuardReq {
    #[serde(default)]
    revert_after_s: Option<f64>,
}

async fn h_ping(body: Option<Json<ExitReq>>) -> ApiResult<Json<Value>> {
    let id = body.and_then(|b| b.0.id).filter(|s| !s.is_empty()).ok_or_else(|| ApiError::bad("id is required"))?;
    Ok(Json(ping(&id).await?))
}
async fn h_login(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(login(&ctx).await?))
}
async fn h_status() -> ApiResult<Json<Value>> {
    Ok(Json(status().await?))
}
async fn h_up(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(set_running(&ctx, true).await?))
}
async fn h_down(State(ctx): State<Ctx>, body: Option<Json<GuardReq>>) -> ApiResult<Json<Value>> {
    let before = status().await.ok();
    let was_running = before.as_ref().is_some_and(|v| v["backend_state"] == "Running");
    let exit = before.and_then(|v| v["exit_node_id"].as_str().map(String::from));
    let v = set_running(&ctx, false).await?;
    let ticket = if was_running && v["backend_state"] != "Running" {
        revert::arm(&ctx, body.and_then(|b| b.0.revert_after_s), "ts-off", "Tailscale off", Undo::TailscaleOn { exit })
    } else {
        None
    };
    Ok(Json(revert::merge(v, ticket)))
}
async fn h_exit(State(ctx): State<Ctx>, body: Option<Json<ExitReq>>) -> ApiResult<Json<Value>> {
    let b = body.map(|b| b.0).unwrap_or_default();
    let prev = status().await.ok().and_then(|v| v["exit_node_id"].as_str().map(String::from));
    let v = set_exit_node(&ctx, b.id).await?;
    let ticket = match v["exit_node_id"].as_str() {
        Some(new) if Some(new) != prev.as_deref() => {
            let name = v["peers"].as_array().and_then(|a| a.iter().find(|p| p["id"] == new)).and_then(|p| p["name"].as_str()).unwrap_or(new);
            revert::arm(&ctx, b.revert_after_s, "exit", &format!("Exit node {name}"), Undo::ExitNode { id: prev })
        }
        _ => None,
    };
    Ok(Json(revert::merge(v, ticket)))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/vpn/tailscale", get(h_status))
        .route("/vpn/tailscale/up", post(h_up))
        .route("/vpn/tailscale/down", post(h_down))
        .route("/vpn/tailscale/exit-node", post(h_exit))
        .route("/vpn/tailscale/ping", post(h_ping))
        .route("/vpn/tailscale/login", post(h_login))
        .route("/vpn/tailscale/taildrop", post(h_taildrop).layer(DefaultBodyLimit::disable()))
}

pub fn start(ctx: &Ctx) {
    let have = binary().is_some();
    ctx.set_cap("tailscale", have);
    ctx.set_cap("taildrop", have);
    let a = ctx.actions();
    a.register(spec("tailscale.up", "Turn Tailscale on"), |ctx, _| async move { set_running(&ctx, true).await });
    a.register(spec("tailscale.down", "Turn Tailscale off (devices on the tailnet lose access to this PC)").danger(), |ctx, _| async move {
        set_running(&ctx, false).await
    });
    a.register(
        spec("tailscale.exit_node", "Route internet traffic through a Tailscale exit node")
            .args(json!({"id": "peer id, name or IP; null/empty = turn the exit node off"}))
            .danger(),
        |ctx, a: Value| async move { set_exit_node(&ctx, a["id"].as_str().or(a["name"].as_str()).map(String::from)).await },
    );
    a.register(spec("tailscale.ping", "Ping a Tailscale device (latency and direct/relay path)").args(json!({"id": "peer id, name or IP"})), |_ctx, a: Value| async move {
        ping(a["id"].as_str().or(a["name"].as_str()).unwrap_or("")).await
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_status_json() {
        let raw = json!({
            "BackendState": "Running",
            "CurrentTailnet": {"Name": "tobin.github", "MagicDNSSuffix": "tail4c2e.ts.net", "MagicDNSEnabled": true},
            "Self": {"ID": "nSelf", "HostName": "Zephyrus", "DNSName": "zephyrus.tail4c2e.ts.net.", "OS": "windows",
                     "UserID": 123, "TailscaleIPs": ["100.101.4.12", "fd7a:115c::1"]},
            "User": {"123": {"LoginName": "tobin@github"}},
            "ExitNodeStatus": {"ID": "nHome", "Online": true},
            "Peer": {
                "nodekey:a": {"ID": "nHome", "HostName": "homelab", "DNSName": "homelab.tail4c2e.ts.net.", "OS": "linux",
                              "TailscaleIPs": ["100.64.20.2"], "Online": true, "CurAddr": "1.2.3.4:41641", "Relay": "sfo",
                              "ExitNode": true, "ExitNodeOption": true, "RxBytes": 10, "TxBytes": 20,
                              "LastSeen": "0001-01-01T00:00:00Z"},
                "nodekey:b": {"ID": "nPhone", "HostName": "localhost", "DNSName": "tobins-iphone.tail4c2e.ts.net.", "OS": "iOS",
                              "TailscaleIPs": ["100.88.12.4"], "Online": false, "CurAddr": "", "Relay": "nyc",
                              "LastSeen": "2026-12-01T10:00:00Z"},
                "nodekey:c": {"ID": "nMac", "HostName": "MacBook", "DNSName": "macbook-air.tail4c2e.ts.net.", "OS": "macOS",
                              "TailscaleIPs": ["100.101.7.33"], "Online": true, "CurAddr": "", "Relay": "sfo"}
            }
        });
        let now = 1_765_000_000_000;
        let v = parse_status(&raw, now);
        assert_eq!(v["installed"], true);
        assert_eq!(v["tailnet"], "tobin.github");
        assert_eq!(v["user"], "tobin@github");
        assert_eq!(v["magic_dns"], true);
        assert_eq!(v["self"]["name"], "zephyrus");
        assert_eq!(v["self"]["ip"], "100.101.4.12");
        assert_eq!(v["self"]["dns"], "zephyrus.tail4c2e.ts.net");
        assert_eq!(v["exit_node_id"], "nHome");
        let p = v["peers"].as_array().unwrap();
        assert_eq!(p.len(), 3);
        assert_eq!(p[0]["name"], "homelab");
        assert_eq!(p[0]["relay"], Value::Null); // direct
        assert_eq!(p[0]["is_exit_node"], true);
        assert_eq!(p[0]["last_seen_ms"], now);
        assert_eq!(p[1]["name"], "macbook-air");
        assert_eq!(p[1]["relay"], "sfo");
        assert_eq!(p[1]["os"], "macos");
        assert_eq!(p[2]["name"], "tobins-iphone");
        assert_eq!(p[2]["os"], "iOS");
        assert_eq!(p[2]["online"], false);
        assert_eq!(p[2]["relay"], Value::Null);
        assert!(p[2]["last_seen_ms"].as_i64().unwrap() > 1_700_000_000_000);
    }

    #[test]
    fn stopped_peers_offline() {
        let raw = json!({"BackendState": "Stopped", "Peer": {"k": {"ID": "n1", "HostName": "x", "Online": true}}});
        let v = parse_status(&raw, 1);
        assert_eq!(v["peers"][0]["online"], false);
        assert_eq!(v["peers"][0]["name"], "x");
        assert_eq!(v["exit_node_id"], Value::Null);
    }

    #[test]
    fn status_extras_and_serve() {
        let raw = json!({
            "BackendState": "Running",
            "Self": {"ID": "nSelf", "DNSName": "laptop.tail072b74.ts.net.", "KeyExpiry": "2027-06-08T03:55:48Z", "Created": "2026-12-10T03:55:48.44Z"},
            "Peer": {
                "k1": {"ID": "n1", "DNSName": "homelab.x.ts.net.", "Addrs": ["192.168.1.10:41641"], "Tags": ["tag:server"], "KeyExpiryDisabled": true, "KeyExpiry": "2027-01-01T00:00:00Z"},
                "k2": {"ID": "n2", "DNSName": "phone.x.ts.net.", "Addrs": null, "Tags": null, "KeyExpiry": "2027-06-08T03:48:21Z", "Created": "0001-01-01T00:00:00Z"}
            }
        });
        let v = parse_status(&raw, 1);
        assert_eq!(v["self"]["key_expiry_ms"], chrono::DateTime::parse_from_rfc3339("2027-06-08T03:55:48Z").unwrap().timestamp_millis());
        assert_eq!(v["peers"][0]["addrs"], json!(["192.168.1.10:41641"]));
        assert_eq!(v["peers"][0]["tags"], json!(["tag:server"]));
        assert_eq!(v["peers"][0]["key_expiry_ms"], Value::Null);
        assert_eq!(v["peers"][1]["addrs"], json!([]));
        assert_eq!(v["peers"][1]["created_ms"], Value::Null);
        assert!(v["peers"][1]["key_expiry_ms"].as_i64().unwrap() > 0);

        let serve = json!({
            "TCP": {"443": {"HTTPS": true}, "2222": {"TCPForward": "127.0.0.1:22"}},
            "Web": {"laptop.tail072b74.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:7777"}, "/files": {"Path": "C:\\Share"}}},
                    "laptop.tail072b74.ts.net:8443": {"Handlers": {"/": {"Text": "hi"}}}},
            "AllowFunnel": {"laptop.tail072b74.ts.net:8443": true}
        });
        assert_eq!(parse_serve(&serve), vec![
            json!({"url": "https://laptop.tail072b74.ts.net", "target": "http://127.0.0.1:7777", "funnel": false}),
            json!({"url": "https://laptop.tail072b74.ts.net/files", "target": "C:\\Share", "funnel": false}),
            json!({"url": "https://laptop.tail072b74.ts.net:8443", "target": "text", "funnel": true}),
            json!({"url": ":2222", "target": "tcp://127.0.0.1:22", "funnel": false}),
        ]);
        assert!(parse_serve(&json!({})).is_empty());
    }

    #[test]
    fn ping_and_login_output() {
        let derp = "pong from macbook-air (100.101.7.33) via DERP(sfo) in 86ms\npong from macbook-air (100.101.7.33) via DERP(sfo) in 84ms\n";
        assert_eq!(parse_ping(derp), Some(json!({"latency_ms": 84, "path": "derp", "relay": "sfo", "endpoint": null})));
        let direct = "pong from homelab (100.64.20.2) via DERP(ord) in 40ms\npong from homelab (100.64.20.2) via 192.168.1.10:41641 in 3ms\n";
        assert_eq!(parse_ping(direct), Some(json!({"latency_ms": 3, "path": "direct", "relay": null, "endpoint": "192.168.1.10:41641"})));
        assert_eq!(parse_ping("ping \"100.1.2.3\" timed out\n"), None);
        assert_eq!(parse_auth_url("To authenticate, visit:"), None);
        assert_eq!(parse_auth_url("\thttps://login.tailscale.com/a/1a2b3c4d5e"), Some("https://login.tailscale.com/a/1a2b3c4d5e".into()));
    }
}
