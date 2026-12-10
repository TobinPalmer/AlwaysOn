//! Tailscale status and control through the `tailscale` CLI (same binary on every OS).
//! `GET /vpn/tailscale` reshapes `tailscale status --json`; up/down/exit-node shell out to
//! `tailscale up|down|set`. Cap `tailscale` = the CLI was found.
use ao_core::actions::spec;
use ao_core::cmd;
use ao_core::{now_ms, ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::State;
use axum::routing::{get, post};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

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
    Ok(parse_status(&raw_status(&bin).await?, now_ms()))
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

#[derive(Deserialize, Default)]
struct ExitReq {
    #[serde(default)]
    id: Option<String>,
}

async fn h_status() -> ApiResult<Json<Value>> {
    Ok(Json(status().await?))
}
async fn h_up(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(set_running(&ctx, true).await?))
}
async fn h_down(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(set_running(&ctx, false).await?))
}
async fn h_exit(State(ctx): State<Ctx>, body: Option<Json<ExitReq>>) -> ApiResult<Json<Value>> {
    Ok(Json(set_exit_node(&ctx, body.map(|b| b.0).unwrap_or_default().id).await?))
}

pub fn router() -> ModRouter {
    axum::Router::new()
        .route("/vpn/tailscale", get(h_status))
        .route("/vpn/tailscale/up", post(h_up))
        .route("/vpn/tailscale/down", post(h_down))
        .route("/vpn/tailscale/exit-node", post(h_exit))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("tailscale", binary().is_some());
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
}
