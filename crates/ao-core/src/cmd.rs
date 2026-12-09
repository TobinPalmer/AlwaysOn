//! Process helpers.
//!
//! Always use these instead of `tokio::process::Command::new` directly: on Windows they set
//! `CREATE_NO_WINDOW` so the background agent never flashes console windows.
//!
//! WSL bridging: on a Windows host, [`linux`] runs a command inside the configured WSL distro
//! (`wsl.exe -d Ubuntu -- …`). On Linux it runs natively. On macOS it runs natively too (there is
//! no WSL) – callers decide whether a Linux-only feature makes sense there.

use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

use crate::Ctx;

#[derive(Debug, Clone, serde::Serialize)]
pub struct Output {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl Output {
    pub fn ok(&self) -> bool {
        self.code == 0
    }
}

/// A `tokio::process::Command` that never opens a console window on Windows.
pub fn command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c.kill_on_drop(true);
    c
}

/// Same for `std::process::Command` (sync contexts).
pub fn std_command(program: &str) -> std::process::Command {
    #[allow(unused_mut)]
    let mut c = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

fn decode(bytes: &[u8]) -> String {
    // wsl.exe (and a few Windows tools) emit UTF-16LE. Detect by NUL density.
    if bytes.len() >= 4 && bytes.iter().skip(1).step_by(2).take(64).filter(|b| **b == 0).count() > 8 {
        let u16s: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        return String::from_utf16_lossy(&u16s).trim_start_matches('\u{feff}').to_string();
    }
    String::from_utf8_lossy(bytes).trim_start_matches('\u{feff}').to_string()
}

/// Run to completion with a timeout. Never panics; spawn errors become code -1.
pub async fn run(program: &str, args: &[&str], timeout: Duration) -> Output {
    let mut c = command(program);
    c.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    run_cmd(c, timeout).await
}

pub async fn run_cmd(mut c: Command, timeout: Duration) -> Output {
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let child = match c.spawn() {
        Ok(ch) => ch,
        Err(e) => return Output { code: -1, stdout: String::new(), stderr: e.to_string() },
    };
    match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(o)) => Output { code: o.status.code().unwrap_or(-1), stdout: decode(&o.stdout), stderr: decode(&o.stderr) },
        Ok(Err(e)) => Output { code: -1, stdout: String::new(), stderr: e.to_string() },
        Err(_) => Output { code: -2, stdout: String::new(), stderr: format!("timed out after {timeout:?}") },
    }
}

/// Run a PowerShell snippet (Windows only; returns code -1 elsewhere).
pub async fn powershell(script: &str, timeout: Duration) -> Output {
    if !cfg!(windows) {
        return Output { code: -1, stdout: String::new(), stderr: "powershell is Windows-only".into() };
    }
    let wrapped = format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; {script}");
    run("powershell.exe", &["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &wrapped], timeout).await
}

/// Build a command that runs inside Linux: via `wsl.exe` on a Windows host, natively otherwise.
/// `as_root` uses `wsl.exe -u root` on Windows (no password needed) or `sudo -n` elsewhere.
pub fn linux_command(ctx: &Ctx, program: &str, args: &[&str], as_root: bool) -> Command {
    if cfg!(windows) {
        let cfg = ctx.config();
        let mut c = command("wsl.exe");
        c.arg("-d").arg(&cfg.wsl.distro);
        if as_root {
            c.arg("-u").arg("root");
        } else if let Some(u) = &cfg.wsl.user {
            c.arg("-u").arg(u);
        }
        c.arg("--exec").arg(program).args(args);
        c
    } else if as_root {
        let mut c = command("sudo");
        c.arg("-n").arg(program).args(args);
        c
    } else {
        let mut c = command(program);
        c.args(args);
        c
    }
}

/// Run a bash -lc script inside Linux (WSL on Windows).
pub async fn linux(ctx: &Ctx, script: &str, as_root: bool, timeout: Duration) -> Output {
    run_cmd(linux_command(ctx, "bash", &["-lc", script], as_root), timeout).await
}

/// Spawn and stream stdout+stderr lines to `on_line`. Returns exit code.
pub async fn stream_lines<F>(mut c: Command, mut on_line: F) -> std::io::Result<i32>
where
    F: FnMut(&str, bool) + Send,
{
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c.spawn()?;
    let out = child.stdout.take().unwrap();
    let err = child.stderr.take().unwrap();
    let mut out = BufReader::new(out).split(b'\n');
    let mut err = BufReader::new(err).split(b'\n');
    let (mut out_done, mut err_done) = (false, false);
    while !(out_done && err_done) {
        tokio::select! {
            l = out.next_segment(), if !out_done => match l? {
                Some(b) => for part in decode(&b).split('\r') { let t = part.trim_end(); if !t.is_empty() { on_line(t, false) } },
                None => out_done = true,
            },
            l = err.next_segment(), if !err_done => match l? {
                Some(b) => for part in decode(&b).split('\r') { let t = part.trim_end(); if !t.is_empty() { on_line(t, true) } },
                None => err_done = true,
            },
        }
    }
    Ok(child.wait().await?.code().unwrap_or(-1))
}

/// Is `program` on PATH?
pub fn which(program: &str) -> bool {
    let exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT").unwrap_or(".EXE;.CMD;.BAT".into()).split(';').map(|s| s.to_lowercase()).collect()
    } else {
        vec![String::new()]
    };
    std::env::var_os("PATH")
        .map(|p| {
            std::env::split_paths(&p).any(|dir| exts.iter().any(|e| dir.join(format!("{program}{e}")).is_file()))
        })
        .unwrap_or(false)
}
