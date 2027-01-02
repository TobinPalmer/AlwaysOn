//! A local CyberGhost OpenVPN profile, supervised by the Windows agent.
use ao_core::{ApiError, ApiResult, Ctx};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

#[cfg(windows)]
use ao_core::cmd;
#[cfg(windows)]
use std::net::Ipv4Addr;
#[cfg(windows)]
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
#[cfg(windows)]
use std::process::Stdio;
#[cfg(windows)]
use std::time::Duration;
#[cfg(windows)]
use tokio::io::{AsyncBufReadExt, BufReader};
#[cfg(windows)]
use tokio::process::Child;
#[cfg(windows)]
use tokio::sync::{watch, Mutex};
#[cfg(windows)]
use windows_sys::Win32::System::Threading::{CreateEventW, SetEvent};

pub const NAME: &str = "CyberGhost";
const CONFIG: &str = "cyberghost.ovpn";
const AUTH: &str = "credentials.txt";
const SETTINGS: &str = "settings.json";
const MAX_UPLOAD_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct CyberGhostSettings {
    pub openvpn_path: Option<String>,
    pub block_ipv6: bool,
    pub redirect_gateway: bool,
    pub disable_dco: bool,
}

impl Default for CyberGhostSettings {
    fn default() -> Self {
        Self {
            openvpn_path: None,
            block_ipv6: true,
            redirect_gateway: true,
            disable_dco: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct OvpnSummary {
    pub remote: Option<String>,
    pub port: Option<String>,
    pub proto: Option<String>,
    pub missing_files: Vec<String>,
}

pub fn folder(ctx: &Ctx) -> PathBuf {
    ctx.paths().data.join("vpn").join("cyberghost")
}

fn load_settings(dir: &Path) -> CyberGhostSettings {
    fs::read_to_string(dir.join(SETTINGS))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_settings(dir: &Path, settings: &CyberGhostSettings) -> ApiResult<()> {
    fs::create_dir_all(dir).map_err(|e| ApiError::internal(format!("Could not create CyberGhost folder: {e}")))?;
    let json = serde_json::to_string_pretty(settings).map_err(ApiError::internal)?;
    fs::write(dir.join(SETTINGS), json).map_err(|e| ApiError::internal(format!("Could not save CyberGhost settings: {e}")))
}

/// Find `openvpn.exe`, checking any configured path, standalone OpenVPN, and CyberGhost 8's bundled binary.
pub fn binary(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(custom) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(custom);
        if p.is_file() {
            return Some(p);
        }
    }
    let rels: &[&[&str]] = &[
        &["OpenVPN", "bin", "openvpn.exe"],
        &["CyberGhost 8", "Applications", "VPN", "Data", "OpenVPN", "x64", "openvpn.exe"],
        &["CyberGhost 8", "Data", "OpenVPN", "x64", "openvpn.exe"],
        &["CyberGhost 8", "Applications", "VPN", "Data", "OpenVPN", "x86", "openvpn.exe"],
        &["CyberGhost 8", "Data", "OpenVPN", "x86", "openvpn.exe"],
    ];
    ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .flat_map(|base| {
            rels.iter().map(move |parts| {
                let mut p = PathBuf::from(&base);
                for seg in *parts {
                    p.push(seg);
                }
                p
            })
        })
        .find(|path| path.is_file())
}

fn strip_quotes(s: &str) -> &str {
    let s = s.trim();
    if s.len() >= 2 && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\''))) {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

fn is_safe_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 96
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains(':')
        && name != CREDENTIALS_FORBIDDEN
        && name != SETTINGS
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

const CREDENTIALS_FORBIDDEN: &str = AUTH;

/// Parse remote host, port, protocol, and any external file directives missing from `dir`.
pub fn parse_ovpn_summary(ovpn: &str, dir: &Path) -> OvpnSummary {
    let mut out = OvpnSummary::default();
    let lower = ovpn.to_ascii_lowercase();
    let has_inline = |tag: &str| lower.contains(&format!("<{tag}>"));
    let mut missing = BTreeSet::new();
    let mut in_inline = false;

    for raw in ovpn.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('<') && !line.starts_with("</") && line.ends_with('>') {
            in_inline = true;
            continue;
        }
        if line.starts_with("</") && line.ends_with('>') {
            in_inline = false;
            continue;
        }
        if in_inline {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(cmd_name) = parts.next() else { continue };
        let key = cmd_name.to_ascii_lowercase();
        match key.as_str() {
            "remote" if out.remote.is_none() => {
                if let Some(host) = parts.next() {
                    out.remote = Some(host.to_string());
                    if let Some(port) = parts.next() {
                        out.port = Some(port.to_string());
                    }
                    if out.proto.is_none() {
                        if let Some(proto) = parts.next() {
                            out.proto = Some(proto.to_string());
                        }
                    }
                }
            }
            "proto" if out.proto.is_none() => {
                if let Some(proto) = parts.next() {
                    out.proto = Some(proto.to_string());
                }
            }
            "ca" | "cert" | "key" | "tls-auth" | "tls-crypt" | "tls-crypt-v2" => {
                if has_inline(&key) {
                    continue;
                }
                let rest = line[cmd_name.len()..].trim();
                let arg = strip_quotes(rest.split_whitespace().next().unwrap_or(""));
                if arg.is_empty() || arg == "[inline]" {
                    continue;
                }
                let fname = Path::new(arg).file_name().and_then(|n| n.to_str()).unwrap_or(arg);
                if !dir.join(fname).is_file() {
                    missing.insert(fname.to_string());
                }
            }
            _ => {}
        }
    }
    out.missing_files = missing.into_iter().collect();
    out
}

fn read_credentials(dir: &Path) -> (String, bool) {
    let Ok(raw) = fs::read_to_string(dir.join(AUTH)) else {
        return (String::new(), false);
    };
    let mut lines = raw.lines().map(str::trim);
    let user = lines.next().unwrap_or_default().to_string();
    let has_pw = lines.next().is_some_and(|p| !p.is_empty());
    let ok = !user.is_empty() && has_pw;
    (user, ok)
}

fn existing_password(dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(dir.join(AUTH)).ok()?;
    let mut lines = raw.lines().map(str::trim);
    let _user = lines.next()?;
    let pw = lines.next()?;
    (!pw.is_empty()).then(|| pw.to_string())
}

fn list_extra_files(dir: &Path) -> Vec<String> {
    let Ok(rd) = fs::read_dir(dir) else {
        return vec![];
    };
    let mut files: Vec<String> = rd
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            let name = e.file_name().to_str()?.to_string();
            if matches!(name.as_str(), CONFIG | AUTH | SETTINGS) {
                return None;
            }
            Some(name)
        })
        .collect();
    files.sort();
    files
}

fn check_setup_detail(dir: &Path, settings: &CyberGhostSettings) -> Result<(PathBuf, OvpnSummary), String> {
    let ovpn_path = dir.join(CONFIG);
    let ovpn = fs::read_to_string(&ovpn_path).ok().filter(|s| !s.trim().is_empty());
    let summary = ovpn
        .as_deref()
        .map(|s| parse_ovpn_summary(s, dir))
        .unwrap_or_default();
    let (user, has_pw) = read_credentials(dir);
    let bin = binary(settings.openvpn_path.as_deref())
        .ok_or_else(|| "Install OpenVPN or CyberGhost 8 on this PC (or set the OpenVPN path in CyberGhost Settings)".to_string())?;
    if ovpn.is_none() {
        return Err("Add your CyberGhost OpenVPN profile (.ovpn) in CyberGhost Settings".to_string());
    }
    if user.is_empty() || !has_pw {
        return Err("Add your CyberGhost manual OpenVPN username and password in CyberGhost Settings".to_string());
    }
    if !summary.missing_files.is_empty() {
        return Err(format!(
            "Upload missing profile files in CyberGhost Settings: {}",
            summary.missing_files.join(", ")
        ));
    }
    Ok((bin, summary))
}

#[cfg(windows)]
static SESSION: Mutex<Option<Session>> = Mutex::const_new(None);

#[cfg(windows)]
#[derive(Clone, Copy, PartialEq, Eq)]
enum Link {
    Connecting,
    Connected,
    Failed(&'static str),
}

#[cfg(windows)]
struct Session {
    child: Child,
    event: OwnedHandle,
    link: watch::Receiver<Link>,
}

#[cfg(windows)]
impl Session {
    fn spawn(ctx: &Ctx, bin: PathBuf, settings: &CyberGhostSettings) -> ApiResult<Self> {
        let event_name = format!("Local\\AlwaysOnCyberGhost-{}", uuid::Uuid::new_v4());
        let wide: Vec<u16> = event_name.encode_utf16().chain([0]).collect();
        let raw = unsafe { CreateEventW(std::ptr::null(), 1, 0, wide.as_ptr()) };
        if raw.is_null() {
            return Err(ApiError::internal("Could not create the OpenVPN stop event"));
        }
        // OpenVPN waits on this event to remove its routes and release the adapter on disconnect.
        let event = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut args: Vec<String> = vec![
            "--config".into(),
            CONFIG.into(),
            "--auth-user-pass".into(),
            AUTH.into(),
            "--auth-nocache".into(),
            "--auth-retry".into(),
            "none".into(),
            "--script-security".into(),
            "1".into(),
        ];
        if settings.disable_dco {
            args.push("--disable-dco".into());
        }
        if settings.block_ipv6 {
            args.extend([
                "--ifconfig-ipv6".into(),
                "fd15:53b6:dead::2/64".into(),
                "fd15:53b6:dead::1".into(),
                "--block-ipv6".into(),
            ]);
        }
        if settings.redirect_gateway {
            args.extend(["--redirect-gateway".into(), "def1".into()]);
            if settings.block_ipv6 {
                args.push("ipv6".into());
            }
        }
        args.extend(["--verb".into(), "3".into(), "--service".into(), event_name.clone(), "0".into()]);

        let mut child = cmd::command(&bin.to_string_lossy())
            .current_dir(folder(ctx))
            .args(&args)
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
                } else if line.trim_end().ends_with("Initialization Sequence Completed") {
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

#[cfg(windows)]
pub async fn status(ctx: &Ctx) -> (Value, Value) {
    let dir = folder(ctx);
    let settings = load_settings(&dir);
    let setup = check_setup_detail(&dir, &settings);
    let session = SESSION.lock().await;
    let state = session.as_ref().map(|s| *s.link.borrow());
    let status = match state {
        Some(Link::Connected) => "Connected",
        Some(Link::Connecting) => "Connecting",
        _ => "Disconnected",
    };
    let ovpn = fs::read_to_string(dir.join(CONFIG)).ok().filter(|s| !s.trim().is_empty());
    let summary = ovpn.as_deref().map(|s| parse_ovpn_summary(s, &dir)).unwrap_or_default();
    let (_, has_creds) = read_credentials(&dir);
    let bin_found = binary(settings.openvpn_path.as_deref()).is_some();
    let profile = if setup.is_ok() || status != "Disconnected" {
        json!({
            "name": NAME,
            "tunnel": "OpenVPN",
            "status": status,
            "server": summary.remote,
        })
    } else {
        Value::Null
    };
    (
        json!({
            "ready": setup.is_ok(),
            "setup": setup.err(),
            "state": status,
            "connected": status == "Connected",
            "remote": summary.remote,
            "proto": summary.proto,
            "openvpn_found": bin_found,
            "has_ovpn": ovpn.is_some(),
            "has_credentials": has_creds,
        }),
        profile,
    )
}

#[cfg(not(windows))]
#[allow(dead_code)]
pub async fn status(_ctx: &Ctx) -> (Value, Value) {
    (Value::Null, Value::Null)
}

pub fn get_config(ctx: &Ctx) -> ApiResult<Value> {
    let dir = folder(ctx);
    let settings = load_settings(&dir);
    let bin = binary(settings.openvpn_path.as_deref());
    let ovpn_content = fs::read_to_string(dir.join(CONFIG)).unwrap_or_default();
    let has_ovpn = !ovpn_content.trim().is_empty();
    let ovpn_summary = if has_ovpn {
        parse_ovpn_summary(&ovpn_content, &dir)
    } else {
        OvpnSummary::default()
    };
    let (username, has_password) = read_credentials(&dir);
    let setup = check_setup_detail(&dir, &settings);
    Ok(json!({
        "ready": setup.is_ok(),
        "setup": setup.err(),
        "openvpn_found": bin.is_some(),
        "openvpn_detected_path": bin.map(|p| p.to_string_lossy().into_owned()),
        "data_dir": dir.to_string_lossy(),
        "has_ovpn": has_ovpn,
        "ovpn_content": ovpn_content,
        "ovpn_summary": ovpn_summary,
        "has_credentials": !username.is_empty() && has_password,
        "has_password": has_password,
        "username": username,
        "extra_files": list_extra_files(&dir),
        "settings": settings,
    }))
}

#[derive(Deserialize)]
pub struct FileUpload {
    pub name: String,
    pub content: String,
}

#[derive(Deserialize, Default)]
pub struct CyberGhostConfigUpdate {
    #[serde(default)]
    pub ovpn_content: Option<String>,
    #[serde(default)]
    pub clear_ovpn: bool,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub clear_credentials: bool,
    #[serde(default)]
    pub files: Option<Vec<FileUpload>>,
    #[serde(default)]
    pub remove_files: Option<Vec<String>>,
    #[serde(default)]
    pub settings: Option<CyberGhostSettings>,
}

pub fn update_config(ctx: &Ctx, req: CyberGhostConfigUpdate) -> ApiResult<Value> {
    let dir = folder(ctx);
    fs::create_dir_all(&dir).map_err(|e| ApiError::internal(format!("Could not create CyberGhost folder: {e}")))?;

    if req.clear_ovpn {
        let _ = fs::remove_file(dir.join(CONFIG));
    } else if let Some(ovpn) = req.ovpn_content {
        if ovpn.len() > MAX_UPLOAD_BYTES {
            return Err(ApiError::bad("OpenVPN profile is too large (max 256 KB)"));
        }
        if !ovpn.trim().is_empty() {
            fs::write(dir.join(CONFIG), ovpn).map_err(|e| ApiError::internal(format!("Could not save OpenVPN profile: {e}")))?;
        }
    }

    if let Some(files) = req.files {
        for f in files {
            let name = f.name.trim();
            if !is_safe_filename(name) {
                return Err(ApiError::bad(format!("Invalid certificate/key file name: {name}")));
            }
            if f.content.len() > MAX_UPLOAD_BYTES {
                return Err(ApiError::bad(format!("{name} is too large (max 256 KB)")));
            }
            fs::write(dir.join(name), f.content).map_err(|e| ApiError::internal(format!("Could not save {name}: {e}")))?;
        }
    }

    if let Some(remove) = req.remove_files {
        for name in remove {
            let name = name.trim();
            if !is_safe_filename(name) {
                return Err(ApiError::bad(format!("Invalid file name: {name}")));
            }
            let _ = fs::remove_file(dir.join(name));
        }
    }

    if req.clear_credentials {
        let _ = fs::remove_file(dir.join(AUTH));
    } else if req.username.is_some() || req.password.is_some() {
        let (cur_user, _) = read_credentials(&dir);
        let user = req.username.unwrap_or(cur_user);
        let user = user.trim();
        let pw_in = req.password.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        let pw = pw_in.or_else(|| existing_password(&dir));
        if user.contains('\n') || user.contains('\r') || pw.as_deref().is_some_and(|p| p.contains('\n') || p.contains('\r')) {
            return Err(ApiError::bad("Credentials cannot contain line breaks"));
        }
        if !user.is_empty() {
            let pw = pw.ok_or_else(|| ApiError::bad("Enter the CyberGhost OpenVPN password"))?;
            fs::write(dir.join(AUTH), format!("{user}\n{pw}\n")).map_err(|e| ApiError::internal(format!("Could not save credentials: {e}")))?;
        }
    }

    if let Some(mut s) = req.settings {
        s.openvpn_path = s.openvpn_path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
        if let Some(ref p) = s.openvpn_path {
            if !Path::new(p).is_file() {
                return Err(ApiError::bad(format!("OpenVPN executable not found at {p}")));
            }
        }
        save_settings(&dir, &s)?;
    }

    get_config(ctx)
}

#[cfg(windows)]
pub async fn connect(ctx: &Ctx) -> ApiResult<Value> {
    let mut slot = SESSION.lock().await;
    let current = slot.as_ref().map(|s| *s.link.borrow());
    let already_connected = current == Some(Link::Connected);
    if already_connected {
        return Ok(json!({"ok": true, "already_connected": true}));
    }
    if current != Some(Link::Connecting) {
        let dir = folder(ctx);
        let settings = load_settings(&dir);
        let (bin, _) = check_setup_detail(&dir, &settings).map_err(ApiError::Conflict)?;
        if let Some(old) = slot.take() {
            old.stop().await;
        }
        *slot = Some(Session::spawn(ctx, bin, &settings)?);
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

#[cfg(windows)]
pub async fn disconnect() -> ApiResult<Value> {
    let mut slot = SESSION.lock().await;
    if let Some(session) = slot.take() {
        session.stop().await;
    }
    Ok(json!({"ok": true}))
}

/// Check traffic from BzMiner's own WSL distro. Mirrored networking still needs to route into the VPN.
#[cfg(windows)]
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
        &["-4", "-fsS", "--noproxy", "*", "--max-time", "6", "https://api.ipify.org"],
        Duration::from_secs(7),
    );
    let linux = cmd::linux_command(
        ctx,
        "curl",
        &["-4", "-fsS", "--noproxy", "*", "--max-time", "6", "https://api.ipify.org"],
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
        return Err(ApiError::Conflict("CyberGhost has not installed the Windows full-tunnel IPv4 routes".into()));
    }
    let host = win.stdout.trim().parse::<Ipv4Addr>().ok();
    if !win.ok() || !wsl.ok() || host.is_none() || host != wsl.stdout.trim().parse::<Ipv4Addr>().ok() {
        return Err(ApiError::Conflict("Could not verify that WSL uses the CyberGhost IPv4 connection".into()));
    }
    // A connect failure or timeout means public IPv6 was blocked. Any response, including
    // a TLS error, means WSL reached a public IPv6 address outside the IPv4-only tunnel.
    if !matches!(v6.code, 7 | 28) || !v6.stdout.trim().is_empty() {
        return Err(ApiError::Conflict("Could not verify that CyberGhost blocks public IPv6 from WSL".into()));
    }
    if SESSION.lock().await.as_ref().is_none_or(|s| *s.link.borrow() != Link::Connected) {
        return Err(ApiError::Conflict("CyberGhost disconnected while checking WSL traffic".into()));
    }
    Ok(())
}

#[cfg(windows)]
pub async fn test_connection(ctx: &Ctx) -> ApiResult<Value> {
    let conn = connect(ctx).await?;
    let already_connected = conn["already_connected"].as_bool().unwrap_or(false);
    match verify_wsl(ctx).await {
        Ok(()) => Ok(json!({
            "ok": true,
            "connected": true,
            "already_connected": already_connected,
            "wsl_verified": true,
            "wsl_error": Value::Null,
        })),
        Err(e) => Ok(json!({
            "ok": true,
            "connected": true,
            "already_connected": already_connected,
            "wsl_verified": false,
            "wsl_error": e.to_string(),
        })),
    }
}

#[cfg(not(any(windows,target_os = "macos")))]
pub async fn test_connection(_ctx: &Ctx) -> ApiResult<Value> {
    Err(ApiError::unsupported("CyberGhost OpenVPN is only supported on Windows"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ao_core::paths::Paths;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!("ao-cg-test-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn ovpn_summary_extracts_remote_and_missing_files() {
        let dir = TempDir::new();
        fs::write(dir.path().join("ca.crt"), "ca").unwrap();
        let ovpn = "client\nproto udp\nremote 89-1-us.cg-dialup.net 443\nca ca.crt\ncert client.crt\nkey client.key\n";
        let sum = parse_ovpn_summary(ovpn, dir.path());
        assert_eq!(sum.remote.as_deref(), Some("89-1-us.cg-dialup.net"));
        assert_eq!(sum.port.as_deref(), Some("443"));
        assert_eq!(sum.proto.as_deref(), Some("udp"));
        assert_eq!(sum.missing_files, vec!["client.crt", "client.key"]);
    }

    #[test]
    fn ovpn_summary_respects_inline_certs() {
        let dir = TempDir::new();
        let ovpn = "remote nl.cg-dialup.net 443 udp\n<ca>\nCERT\n</ca>\n<cert>\nCERT\n</cert>\n<key>\nKEY\n</key>\n";
        let sum = parse_ovpn_summary(ovpn, dir.path());
        assert_eq!(sum.remote.as_deref(), Some("nl.cg-dialup.net"));
        assert_eq!(sum.port.as_deref(), Some("443"));
        assert_eq!(sum.proto.as_deref(), Some("udp"));
        assert!(sum.missing_files.is_empty());
    }

    #[test]
    fn config_roundtrip_hides_password_and_preserves_it() {
        let dir = TempDir::new();
        let ctx = Ctx::new(Paths { data: dir.path().to_path_buf() });
        let res = update_config(
            &ctx,
            CyberGhostConfigUpdate {
                ovpn_content: Some("client\nremote test.cg.net 443\n<ca>\nx\n</ca>\n".into()),
                username: Some("cguser".into()),
                password: Some("supersecret".into()),
                settings: Some(CyberGhostSettings {
                    block_ipv6: false,
                    redirect_gateway: true,
                    disable_dco: false,
                    openvpn_path: None,
                }),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(res["username"], "cguser");
        assert_eq!(res["has_password"], true);
        assert_eq!(res["has_credentials"], true);
        assert_eq!(res["has_ovpn"], true);
        assert!(!res.to_string().contains("supersecret"));
        // Update username only without wiping existing password
        let res2 = update_config(
            &ctx,
            CyberGhostConfigUpdate {
                username: Some("cguser2".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(res2["username"], "cguser2");
        assert_eq!(res2["has_password"], true);
        assert_eq!(existing_password(&folder(&ctx)).as_deref(), Some("supersecret"));
    }
}
