//! A single, short-lived CPX terminal. The client can send keystrokes to CPX,
//! but cannot choose a program, a working directory, or arbitrary arguments.
use crate::auth::AuthedDevice;
use ao_core::{ApiError, ApiResult, Ctx};
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State,
    },
    response::Response,
    routing::get,
    Extension, Json, Router,
};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::LazyLock,
    time::{Duration, Instant},
};
use tokio::{
    sync::{mpsc, Mutex},
    time::timeout,
};
use uuid::Uuid;

pub fn routes() -> Router<Ctx> {
    Router::new()
        .route("/usage/cpx", get(status).post(prepare))
        .route("/usage/cpx/session", get(upgrade))
}

#[derive(Deserialize, Debug, PartialEq)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Dashboard,
    Swap,
    New,
    Accounts,
    SyncAccounts,
    SyncVault,
    Unlock,
    Forget,
    Password,
    Key,
    Pair { public_key: String },
    Open,
    Refresh,
    Fix,
    Force,
    Update,
    AutoUpdate,
    Models,
    RepairAuth,
    Failover,
    TestLogin,
}

impl Action {
    fn args(&self) -> ApiResult<Vec<&str>> {
        use Action::*;
        Ok(match self {
            Dashboard => vec![],
            Swap => vec!["swap"],
            New => vec!["new"],
            Accounts => vec!["swap", "accounts"],
            SyncAccounts => vec!["swap", "sync"],
            SyncVault => vec!["vault", "sync"],
            Unlock => vec!["vault", "unlock"],
            Forget => vec!["vault", "forget"],
            Password => vec!["vault", "passwd"],
            Key => vec!["vault", "key"],
            Pair { public_key: k } => {
                if k.len() != 62
                    || !k.starts_with("age1")
                    || !k
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
                {
                    return Err(ApiError::bad("Enter the other computer’s public age key."));
                }
                vec!["vault", "pair", k]
            }
            Open => vec!["vault", "open"],
            Refresh => vec!["--refresh"],
            Fix => vec!["--once"],
            Force => vec!["--once", "--force"],
            AutoUpdate => vec!["--once", "--auto-update"],
            Update => vec!["--update"],
            Models => vec!["--sync-models"],
            RepairAuth => vec!["--repair-t3-auth"],
            Failover => vec!["--enable-failover"],
            TestLogin => vec!["test-login"],
        })
    }

    fn interactive(&self) -> bool {
        matches!(
            self,
            Self::Dashboard
                | Self::Swap
                | Self::New
                | Self::Unlock
                | Self::Password
                | Self::TestLogin
        )
    }
}

#[cfg(not(windows))]
fn program(_: &Ctx) -> Option<CommandBuilder> {
    let home = dirs::home_dir()?;
    let bin = home.join(".local/bin");
    let path = std::env::var_os("PATH").unwrap_or_default();
    let dirs: Vec<_> = [bin, "/opt/homebrew/bin".into(), "/usr/local/bin".into()]
        .into_iter()
        .chain(std::env::split_paths(&path).filter(|p| p.is_absolute()))
        .collect();
    let default = dirs[0].join("cliproxy-hub");
    let exe = std::env::var_os("ALWAYSON_CPX")
        .map(std::path::PathBuf::from)
        .or_else(|| default.is_file().then_some(default))
        .or_else(|| dirs.iter().map(|d| d.join("cpx")).find(|p| p.is_file()))?;
    if !exe.is_absolute() || !exe.is_file() {
        return None;
    }
    let mut cmd = CommandBuilder::new(exe);
    cmd.cwd(home);
    cmd.env("PATH", std::env::join_paths(dirs).ok()?);
    Some(cmd)
}

#[cfg(windows)]
fn program(ctx: &Ctx) -> Option<CommandBuilder> {
    let cfg = ctx.config();
    if !cfg.wsl.enabled {
        return None;
    }
    let mut cmd = CommandBuilder::new("wsl.exe");
    cmd.args(["-d", &cfg.wsl.distro]);
    if let Some(user) = &cfg.wsl.user {
        cmd.args(["-u", user]);
    }
    // Only this fixed script is interpreted. CPX arguments are positional.
    cmd.args(["--exec","/bin/sh","-c",r#"cd "$HOME" && export PATH="$HOME/.local/bin:$PATH" TERM=xterm-256color && exec "$HOME/.local/bin/cliproxy-hub" "$@""#,"cpx"]);
    Some(cmd)
}

async fn status(State(ctx): State<Ctx>) -> Json<Value> {
    let mut available = program(&ctx).is_some();
    if cfg!(windows) && available {
        available = ao_core::cmd::linux(
            &ctx,
            r#"test -x "$HOME/.local/bin/cliproxy-hub""#,
            false,
            Duration::from_secs(6),
        )
        .await
        .ok();
    }
    Json(json!({"available":available}))
}

// A cross-site WebSocket may carry a cookie. Require a single-use ticket from
// an authenticated JSON POST too. Never put the ticket or input in a URL.
struct Ticket {
    id: Uuid,
    issued: Instant,
    action: Action,
}
static TICKETS: LazyLock<parking_lot::Mutex<HashMap<String, Ticket>>> =
    LazyLock::new(Default::default);
static SESSION: Mutex<()> = Mutex::const_new(());
const TTL: Duration = Duration::from_secs(30);

async fn prepare(
    State(ctx): State<Ctx>,
    Extension(device): Extension<AuthedDevice>,
    Json(action): Json<Action>,
) -> ApiResult<Json<Value>> {
    action.args()?;
    if program(&ctx).is_none() {
        return Err(ApiError::unsupported("Install CPX on this computer."));
    }
    if SESSION.try_lock().is_err() {
        return Err(ApiError::Conflict(
            "Close the other AlwaysOn CPX session first.".into(),
        ));
    }
    let id = Uuid::new_v4();
    let mut tickets = TICKETS.lock();
    tickets.retain(|_, t| t.issued.elapsed() < TTL);
    tickets.insert(
        device.id,
        Ticket {
            id,
            issued: Instant::now(),
            action,
        },
    );
    Ok(Json(json!({"ticket":id})))
}

fn redeem(device: &str, token: &str) -> Option<Action> {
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
            let Ok(Some(Ok(Message::Text(token)))) =
                timeout(Duration::from_secs(8), ws.recv()).await
            else {
                return;
            };
            let Some(action) = redeem(&device.id, &token) else {
                return;
            };
            let Ok(_guard) = SESSION.try_lock() else {
                let _ = ws.send(Message::Text("busy".into())).await;
                return;
            };
            let Some(mut cmd) = program(&ctx) else { return };
            let Ok(args) = action.args() else { return };
            cmd.args(args);
            cmd.env("TERM", "xterm-256color");
            let result = run(&mut ws, cmd, action.interactive()).await;
            let _ = ws.send(Message::Text(result.into())).await;
            let _ = ws.send(Message::Close(None)).await;
        })
}

struct Terminal {
    child: Box<dyn Child + Send + Sync>,
    _master: Box<dyn MasterPty + Send>,
    input: mpsc::Sender<String>,
    output: mpsc::Receiver<Vec<u8>>,
}

fn launch(cmd: CommandBuilder) -> anyhow::Result<Terminal> {
    let pair = native_pty_system().openpty(PtySize {
        rows: 36,
        cols: 84,
        ..Default::default()
    })?;
    let mut reader = pair.master.try_clone_reader()?;
    let mut writer = pair.master.take_writer()?;
    let child = pair.slave.spawn_command(cmd)?;
    drop(pair.slave);
    let (tx, output) = mpsc::channel(32);
    let (input, mut rx) = mpsc::channel::<String>(64);
    tokio::task::spawn_blocking(move || {
        let mut buf = [0; 8192];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || tx.blocking_send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    tokio::task::spawn_blocking(move || {
        while let Some(data) = rx.blocking_recv() {
            if writer.write_all(data.as_bytes()).is_err() {
                break;
            }
        }
    });
    Ok(Terminal {
        child,
        _master: pair.master,
        input,
        output,
    })
}

async fn run(ws: &mut WebSocket, cmd: CommandBuilder, interactive: bool) -> &'static str {
    let Ok(Ok(mut term)) = tokio::task::spawn_blocking(move || launch(cmd)).await else {
        return "launch_failed";
    };
    let mut poll = tokio::time::interval(Duration::from_millis(150));
    let mut last_input = Instant::now();
    let mut output_open = true;
    let result = loop {
        tokio::select! {
            msg = ws.recv() => match msg {
                Some(Ok(Message::Text(data))) if interactive => {
                    last_input = Instant::now();
                    if term.input.try_send(data.to_string()).is_err() { break "input_failed"; }
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => break "closed",
            },
            data = term.output.recv(), if output_open => {
                let Some(data) = data else { output_open = false; continue; };
                if !matches!(timeout(Duration::from_secs(10),ws.send(Message::Binary(data.into()))).await, Ok(Ok(()))) { break "closed"; }
            }
            _ = poll.tick() => {
                if last_input.elapsed() > Duration::from_secs(900) { break "expired"; }
                match term.child.try_wait() {
                    Ok(None) => continue,
                    Ok(Some(status)) => {
                        // Drain final output, even when a short command exits before the first tick.
                        let _ = timeout(Duration::from_secs(1), async {
                            while let Some(data) = term.output.recv().await {
                                if ws.send(Message::Binary(data.into())).await.is_err() { break; }
                            }
                        }).await;
                        return if status.success() { "done" } else { "failed" };
                    }
                    Err(_) => break "failed",
                }
            }
        }
    };
    let _ = tokio::task::spawn_blocking(move || {
        drop(term.input);
        drop(term.output);
        let _ = term.child.kill();
        let _ = term.child.wait();
    })
    .await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_fixed_operations_and_public_pairing_keys() {
        assert!(serde_json::from_value::<Action>(json!({"action":"shell"})).is_err());
        assert!(Action::Pair {
            public_key: "age1; echo bad".into()
        }
        .args()
        .is_err());
        assert_eq!(Action::SyncVault.args().unwrap(), ["vault", "sync"]);
        assert_eq!(Action::New.args().unwrap(), ["new"]);
        assert!(!Action::Refresh.interactive());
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
                    action: Action::Swap,
                },
            );
        };
        add(Instant::now() - TTL);
        assert!(redeem("a", &id.to_string()).is_none());
        add(Instant::now());
        assert!(redeem("b", &id.to_string()).is_none());
        assert!(redeem("a", &Uuid::new_v4().to_string()).is_none());
        assert_eq!(redeem("a", &id.to_string()), Some(Action::Swap));
        assert!(redeem("a", &id.to_string()).is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn pty_is_interactive_and_delivers_output() {
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.args([
            "-c",
            "test -t 0 && read line && printf 'received %s' \"$line\"",
        ]);
        let mut term = launch(cmd).unwrap();
        term.input.send("sample\r".into()).await.unwrap();
        let mut output = vec![];
        timeout(Duration::from_secs(4), async {
            while let Some(chunk) = term.output.recv().await {
                output.extend(chunk);
            }
        })
        .await
        .unwrap();
        assert!(term.child.wait().unwrap().success());
        assert!(String::from_utf8_lossy(&output).contains("received sample"));
    }
}
