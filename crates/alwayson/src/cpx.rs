//! CPX has no network listener. Each operation uses a private JSON pipe to a
//! short-lived local adapter linked against the installed CPX modules.
use crate::auth::AuthedDevice;
use ao_core::{cmd, ApiError, ApiResult, Ctx};
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State,
    },
    response::Response,
    routing::get,
    Extension, Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    process::Stdio,
    sync::LazyLock,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::Mutex,
    time::timeout,
};
use uuid::Uuid;

pub fn routes() -> Router<Ctx> {
    Router::new()
        .route("/usage/cpx", get(status).post(prepare))
        .route("/usage/cpx/session", get(upgrade))
}

const BOOTSTRAP: &str = include_str!("cpx/bootstrap.py");
const BRIDGE: &str = include_str!("cpx/bridge.rs");
fn helper(ctx: &Ctx, mode: &str) -> tokio::process::Command {
    let mut c = cmd::linux_command(ctx, "python3", &["-I", "-c", BOOTSTRAP, mode], false);
    if !cfg!(windows) {
        if let Some(home) = std::env::home_dir() {
            c.current_dir(home);
        }
        c.env(
            "PATH",
            format!(
                "/opt/homebrew/bin:/usr/local/bin:{}",
                std::env::var("PATH").unwrap_or_default()
            ),
        );
    }
    c
}

async fn status(State(ctx): State<Ctx>) -> Json<Value> {
    if !cfg!(windows) || ctx.config().wsl.enabled {
        let out = cmd::run_cmd(helper(&ctx, "status"), Duration::from_secs(6)).await;
        if out.ok() {
            if let Ok(v) = serde_json::from_str::<Value>(&out.stdout) {
                return Json(
                    json!({"gui":true,"available":v["available"]==true,"linux":v["linux"]==true}),
                );
            }
        }
    }
    Json(json!({"available":false}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    action: String,
    gui: bool,
}
fn supported(action: &str) -> bool {
    matches!(
        action,
        "overview"
            | "check"
            | "scan"
            | "settings"
            | "probe"
            | "restart"
            | "priority"
            | "main"
            | "toggle"
            | "reset"
            | "retry"
            | "save"
            | "add"
            | "delete"
            | "login"
            | "unlock"
            | "password"
            | "fix"
            | "force"
            | "sync_vault"
            | "sync_accounts"
            | "directory"
            | "open"
            | "key"
            | "forget"
            | "pair"
            | "refresh"
            | "models"
            | "repair_auth"
            | "failover"
            | "update"
            | "auto_update"
    )
}

// The initial POST has no login fields. Only the paired device can redeem
// this ticket, once, and only for the action chosen in the GUI.
struct Ticket {
    id: Uuid,
    issued: Instant,
    action: String,
}
static TICKETS: LazyLock<parking_lot::Mutex<HashMap<String, Ticket>>> =
    LazyLock::new(Default::default);
static SESSION: Mutex<()> = Mutex::const_new(());
const TTL: Duration = Duration::from_secs(30);

async fn prepare(
    State(ctx): State<Ctx>,
    Extension(device): Extension<AuthedDevice>,
    Json(req): Json<Request>,
) -> ApiResult<Json<Value>> {
    if !req.gui || !supported(&req.action) || (cfg!(windows) && !ctx.config().wsl.enabled) {
        return Err(ApiError::bad("Unsupported CPX operation."));
    }
    let id = Uuid::new_v4();
    let mut tickets = TICKETS.lock();
    tickets.retain(|_, t| t.issued.elapsed() < TTL);
    tickets.insert(
        device.id,
        Ticket {
            id,
            issued: Instant::now(),
            action: req.action,
        },
    );
    Ok(Json(json!({"ticket":id})))
}

fn redeem(device: &str, token: &str) -> Option<String> {
    let mut tickets = TICKETS.lock();
    let ticket = tickets.get(device)?;
    if ticket.id != Uuid::parse_str(token).ok()? || ticket.issued.elapsed() >= TTL {
        return None;
    }
    Some(tickets.remove(device)?.action)
}

async fn upgrade(
    State(ctx): State<Ctx>,
    Extension(device): Extension<AuthedDevice>,
    ws: WebSocketUpgrade,
) -> Response {
    ws.max_message_size(16384)
        .on_upgrade(move |mut ws| async move {
            let Ok(Some(Ok(Message::Text(first)))) =
                timeout(Duration::from_secs(8), ws.recv()).await
            else {
                return;
            };
            let Ok(mut input) = serde_json::from_str::<Value>(&first) else {
                return;
            };
            let Some(action) = input["ticket"].as_str().and_then(|t| redeem(&device.id, t)) else {
                return;
            };
            let Some(obj) = input.as_object_mut() else {
                return;
            };
            obj.remove("ticket");
            obj.insert("action".into(), Value::String(action));
            let result = timeout(Duration::from_secs(960), run(&mut ws, &ctx, input)).await;
            let error = match result {
                Ok(Ok(())) => None,
                Ok(Err(e)) => Some(e),
                Err(_) => Some("CPX timed out. Check the result before trying again."),
            };
            if let Some(error) = error {
                let _ = ws
                    .send(Message::Text(json!({"error":error}).to_string().into()))
                    .await;
            }
            let _ = ws.send(Message::Close(None)).await;
        })
}

const SETUP:&str="Could not start the CPX integration. Check the installed CPX checkout, Python, and offline Cargo dependencies.";
async fn run(ws: &mut WebSocket, ctx: &Ctx, input: Value) -> Result<(), &'static str> {
    let _guard = timeout(Duration::from_secs(3), SESSION.lock())
        .await
        .map_err(|_| "CPX is busy. Finish the current operation first.")?;
    let mut child = helper(ctx, "run")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| SETUP)?;
    let mut writer = child.stdin.take().ok_or(SETUP)?;
    let mut lines = BufReader::new(child.stdout.take().ok_or(SETUP)?).lines();
    let source = serde_json::to_string(BRIDGE).map_err(|_| SETUP)?;
    writer
        .write_all(format!("{source}\n").as_bytes())
        .await
        .map_err(|_| SETUP)?;
    let mut input = input;
    if let Some(handle) = input["handle"].as_str() {
        input["selected_file"] = ao_extras::usage::resolve_cpx_account(handle).await.into();
    }
    let mut pending = Some(input);
    let mut prompt = String::new();
    let mut connected = true;
    loop {
        tokio::select! {
            line=lines.next_line()=>{
                let line=line.map_err(|_|SETUP)?.ok_or(SETUP)?;
                let frame:Value=serde_json::from_str(&line).map_err(|_|SETUP)?;
                if frame["ready"]==true {
                    let req=pending.take().ok_or(SETUP)?;
                    writer.write_all(format!("{req}\n").as_bytes()).await.map_err(|_|SETUP)?;
                    continue;
                }
                prompt=frame["prompt"].as_str().unwrap_or_default().to_owned();
                let done=frame.get("result").is_some() || frame.get("error").is_some();
                if !done && frame.get("progress").is_none(){return Err(SETUP);}
                if connected && ws.send(Message::Text(line.into())).await.is_err() {
                    connected=false;
                    let _=writer.shutdown().await;
                }
                if done{
                    let _=timeout(Duration::from_secs(3),child.wait()).await;
                    return Ok(());
                }
            }
            msg=ws.recv(),if connected=>match msg {
                Some(Ok(Message::Text(s)))=>{
                    let v:Value=serde_json::from_str(&s).map_err(|_|"Invalid input.")?;
                    let event=v["event"].as_str().unwrap_or_default();
                    if event=="cancel" || (prompt=="phone" && event=="phone") || (prompt=="code" && matches!(event,"code"|"resend"|"change")){
                        writer.write_all(format!("{v}\n").as_bytes()).await.map_err(|_|"Could not send verification input.")?;
                        prompt.clear();
                    }
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_)))=>{}
                _=>{
                    if pending.is_some(){return Ok(());}
                    // EOF cancels OAuth and lets CPX clean up its browser. An
                    // in-flight atomic vault write or sync must finish safely.
                    connected=false;
                    let _=writer.shutdown().await;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_terminal_or_arbitrary_commands() {
        for s in [
            "shell",
            "swap",
            "dashboard",
            "--auth-dir",
            "exec",
            "sync_vault; echo",
        ] {
            assert!(!supported(s));
        }
        assert!(supported("sync_vault") && supported("login") && supported("add"));
        assert!(
            serde_json::from_value::<Request>(json!({"action":"add","gui":true,"argv":[]}))
                .is_err()
        );
    }
    #[test]
    fn tickets_are_bound_to_device_and_single_use() {
        let id = Uuid::new_v4();
        let add = |issued| {
            TICKETS.lock().insert(
                "a".into(),
                Ticket {
                    id,
                    issued,
                    action: "login".into(),
                },
            );
        };
        add(Instant::now() - TTL);
        assert!(redeem("a", &id.to_string()).is_none());
        add(Instant::now());
        assert!(redeem("b", &id.to_string()).is_none());
        assert!(redeem("a", &Uuid::new_v4().to_string()).is_none());
        assert_eq!(redeem("a", &id.to_string()).as_deref(), Some("login"));
        assert!(redeem("a", &id.to_string()).is_none());
    }
}
