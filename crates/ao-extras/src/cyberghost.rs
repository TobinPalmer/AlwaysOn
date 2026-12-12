//! A local CyberGhost OpenVPN profile, supervised by the Windows agent.
use ao_core::{cmd, ApiError, ApiResult, Ctx};
use serde_json::{json, Value};
use std::net::Ipv4Addr;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Child;
use tokio::sync::{watch, Mutex};
use windows_sys::Win32::System::Threading::{CreateEventW, SetEvent};

pub const NAME: &str = "CyberGhost";
const CONFIG: &str = "cyberghost.ovpn";
const AUTH: &str = "credentials.txt";
static SESSION: Mutex<Option<Session>> = Mutex::const_new(None);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Link {
    Connecting,
    Connected,
    Failed(&'static str),
}

struct Session {
    child: Child,
    event: OwnedHandle,
    link: watch::Receiver<Link>,
}

fn folder(ctx: &Ctx) -> PathBuf {
    ctx.paths().data.join("vpn").join("cyberghost")
}

fn binary() -> Option<PathBuf> {
    ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|base| {
            PathBuf::from(base)
                .join("OpenVPN")
                .join("bin")
                .join("openvpn.exe")
        })
        .find(|path| path.is_file())
}

fn check_setup(ctx: &Ctx) -> Result<PathBuf, &'static str> {
    let bin = binary().ok_or("Install the OpenVPN client on this PC")?;
    let folder = folder(ctx);
    if [CONFIG, AUTH].iter().any(|name| {
        !folder
            .join(name)
            .metadata()
            .is_ok_and(|file| file.is_file() && file.len() > 0)
    }) {
        return Err("Add the CyberGhost OpenVPN profile and credentials on this PC");
    }
    Ok(bin)
}

impl Session {
    fn spawn(ctx: &Ctx, bin: PathBuf) -> ApiResult<Self> {
        let event_name = format!("Local\\AlwaysOnCyberGhost-{}", uuid::Uuid::new_v4());
        let wide: Vec<u16> = event_name.encode_utf16().chain([0]).collect();
        let raw = unsafe { CreateEventW(std::ptr::null(), 1, 0, wide.as_ptr()) };
        if raw.is_null() {
            return Err(ApiError::internal(
                "Could not create the OpenVPN stop event",
            ));
        }
        // OpenVPN waits on this event to remove its routes and release the adapter on disconnect.
        let event = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut child = cmd::command(&bin.to_string_lossy())
            .current_dir(folder(ctx))
            .args([
                "--config",
                CONFIG,
                "--auth-user-pass",
                AUTH,
                "--auth-nocache",
                "--auth-retry",
                "none",
                "--script-security",
                "1",
                // CyberGhost's manual profile is IPv4-only. Route public IPv6 to OpenVPN
                // for rejection so it cannot fall back to the physical adapter.
                "--disable-dco",
                "--ifconfig-ipv6",
                "fd15:53b6:dead::2/64",
                "fd15:53b6:dead::1",
                "--redirect-gateway",
                "def1",
                "ipv6",
                "--block-ipv6",
                "--verb",
                "3",
                "--service",
                &event_name,
                "0",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| ApiError::Conflict("Could not start OpenVPN for CyberGhost".into()))?;
        let (tx, link) = watch::channel(Link::Connecting);
        let mut lines = BufReader::new(child.stdout.take().expect("piped OpenVPN stdout")).lines();
        tokio::spawn(async move {
            while let Ok(Some(line)) = lines.next_line().await {
                let next = if line.contains("AUTH_FAILED") {
                    Link::Failed("CyberGhost rejected the OpenVPN credentials")
                } else if line
                    .trim_end()
                    .ends_with("Initialization Sequence Completed")
                {
                    Link::Connected
                } else if line.contains("SIGUSR1") || line.contains("Restart pause") {
                    Link::Connecting
                } else if line.contains("Exiting due to fatal error") {
                    Link::Failed("OpenVPN could not connect. Check the profile, certificates and agent permissions")
                } else {
                    continue;
                };
                tx.send_replace(next);
            }
            if !matches!(*tx.borrow(), Link::Failed(_)) {
                tx.send_replace(Link::Failed("The CyberGhost OpenVPN process exited"));
            }
        });
        Ok(Self { child, event, link })
    }

    async fn stop(mut self) {
        let signaled = unsafe { SetEvent(self.event.as_raw_handle()) != 0 };
        if !signaled
            || !matches!(
                tokio::time::timeout(Duration::from_secs(5), self.child.wait()).await,
                Ok(Ok(_))
            )
        {
            let _ = self.child.kill().await;
        }
    }
}

pub async fn status(ctx: &Ctx) -> (Value, Value) {
    let setup = check_setup(ctx);
    let session = SESSION.lock().await;
    let state = session.as_ref().map(|s| *s.link.borrow());
    let status = match state {
        Some(Link::Connected) => "Connected",
        Some(Link::Connecting) => "Connecting",
        _ => "Disconnected",
    };
    let profile = if setup.is_ok() || status != "Disconnected" {
        json!({"name": NAME, "tunnel": "OpenVPN", "status": status, "server": null})
    } else {
        Value::Null
    };
    (
        json!({"ready": setup.is_ok(), "setup": setup.err()}),
        profile,
    )
}

pub async fn connect(ctx: &Ctx) -> ApiResult<Value> {
    let mut slot = SESSION.lock().await;
    let current = slot.as_ref().map(|s| *s.link.borrow());
    let already_connected = current == Some(Link::Connected);
    if already_connected {
        return Ok(json!({"ok": true, "already_connected": true}));
    }
    if current != Some(Link::Connecting) {
        let bin = check_setup(ctx).map_err(|e| ApiError::Conflict(e.into()))?;
        if let Some(old) = slot.take() {
            old.stop().await;
        }
        *slot = Some(Session::spawn(ctx, bin)?);
    }
    let mut link = slot.as_ref().expect("OpenVPN session").link.clone();
    let result = tokio::time::timeout(Duration::from_secs(40), async {
        loop {
            match *link.borrow_and_update() {
                Link::Connected => return Ok(()),
                Link::Failed(message) => return Err(message),
                Link::Connecting => {}
            }
            if link.changed().await.is_err() {
                return Err("The CyberGhost OpenVPN process exited");
            }
        }
    })
    .await
    .unwrap_or(Err("CyberGhost did not connect within 40 seconds"));
    if let Err(message) = result {
        if let Some(failed) = slot.take() {
            failed.stop().await;
        }
        return Err(ApiError::Conflict(message.into()));
    }
    Ok(json!({"ok": true, "already_connected": false}))
}

pub async fn disconnect() -> ApiResult<Value> {
    let mut slot = SESSION.lock().await;
    if let Some(session) = slot.take() {
        session.stop().await;
    }
    Ok(json!({"ok": true}))
}

/// Check traffic from BzMiner's own WSL distro. Mirrored networking still needs to route into the VPN.
pub async fn verify_wsl(ctx: &Ctx) -> ApiResult<()> {
    let routes = cmd::powershell(
        r#"$low = Find-NetRoute -RemoteIPAddress 1.1.1.1 -ErrorAction Stop | Where-Object DestinationPrefix -eq '0.0.0.0/1'
$high = Find-NetRoute -RemoteIPAddress 208.67.222.222 -ErrorAction Stop | Where-Object DestinationPrefix -eq '128.0.0.0/1'
if (!$low -or !$high -or $low.InterfaceIndex -ne $high.InterfaceIndex) { exit 1 }
$adapter = Get-NetAdapter -InterfaceIndex $low.InterfaceIndex -IncludeHidden -ErrorAction Stop
if ($adapter.Status -ne 'Up' -or $adapter.InterfaceDescription -notmatch 'OpenVPN|TAP-Windows|Wintun') { exit 1 }"#,
        Duration::from_secs(8),
    );
    let windows = cmd::run(
        "curl.exe",
        &[
            "-4",
            "-fsS",
            "--noproxy",
            "*",
            "--max-time",
            "6",
            "https://api.ipify.org",
        ],
        Duration::from_secs(7),
    );
    let linux = cmd::linux_command(
        ctx,
        "curl",
        &[
            "-4",
            "-fsS",
            "--noproxy",
            "*",
            "--max-time",
            "6",
            "https://api.ipify.org",
        ],
        false,
    );
    let ipv6 = cmd::linux_command(
        ctx,
        "curl",
        &[
            "-6",
            "-sS",
            "-o",
            "/dev/null",
            "--noproxy",
            "*",
            "--connect-timeout",
            "4",
            "--max-time",
            "5",
            "--write-out",
            "%{remote_ip}",
            "https://[2606:4700:4700::1111]/",
        ],
        false,
    );
    let (routes, win, wsl, v6) = tokio::join!(
        routes,
        windows,
        cmd::run_cmd(linux, Duration::from_secs(7)),
        cmd::run_cmd(ipv6, Duration::from_secs(7))
    );
    if !routes.ok() {
        return Err(ApiError::Conflict(
            "CyberGhost has not installed the Windows full-tunnel IPv4 routes".into(),
        ));
    }
    let host = win.stdout.trim().parse::<Ipv4Addr>().ok();
    if !win.ok()
        || !wsl.ok()
        || host.is_none()
        || host != wsl.stdout.trim().parse::<Ipv4Addr>().ok()
    {
        return Err(ApiError::Conflict(
            "Could not verify that WSL uses the CyberGhost IPv4 connection".into(),
        ));
    }
    // A connect failure or timeout means public IPv6 was blocked. Any response, including
    // a TLS error, means WSL reached a public IPv6 address outside the IPv4-only tunnel.
    if !matches!(v6.code, 7 | 28) || !v6.stdout.trim().is_empty() {
        return Err(ApiError::Conflict(
            "Could not verify that CyberGhost blocks public IPv6 from WSL".into(),
        ));
    }
    if SESSION
        .lock()
        .await
        .as_ref()
        .is_none_or(|s| *s.link.borrow() != Link::Connected)
    {
        return Err(ApiError::Conflict(
            "CyberGhost disconnected while checking WSL traffic".into(),
        ));
    }
    Ok(())
}
