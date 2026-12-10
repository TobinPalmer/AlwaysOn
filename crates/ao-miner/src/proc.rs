//! BzMiner process management. Processes run inside Linux (WSL on Windows) through
//! `ao_core::cmd::linux_command`, each in its own working directory
//! `~/.cache/alwayson/miner/<coin>` — that cwd marks a process as ours, so we can always find
//! and kill it on the Linux side (killing `wsl.exe` alone doesn't reliably stop the Linux child).
use parking_lot::Mutex;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::sync::oneshot;

use ao_core::{cmd, Ctx};

pub type LineSink = Arc<dyn Fn(&str, &str) + Send + Sync>; // (stream, line)

pub struct Proc {
    pub started_ms: i64,
    pub linux_pid: Arc<Mutex<Option<u32>>>,
    pub exit: Arc<Mutex<Option<i32>>>,
    /// Adopted via takeover: a BzMiner started outside AlwaysOn. We only watch it (no output),
    /// `pid()` is the miner itself, and stopping it needs [`kill_pid`] (it lacks our cwd marker).
    pub adopted: bool,
    kill: Option<oneshot::Sender<()>>,
}

impl Proc {
    pub fn exited(&self) -> Option<i32> {
        *self.exit.lock()
    }
    pub fn pid(&self) -> Option<u32> {
        *self.linux_pid.lock()
    }
    /// Kill the local child (`wsl.exe` on Windows, bzminer itself elsewhere).
    pub fn kill_local(&mut self) {
        if let Some(k) = self.kill.take() {
            let _ = k.send(());
        }
    }
    pub async fn wait_exit(&self, timeout: Duration) -> Option<i32> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if let Some(c) = self.exited() {
                return Some(c);
            }
            if tokio::time::Instant::now() >= deadline {
                return None;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

const LAUNCH: &str = r#"echo "AOPID $$"; d="$HOME/.cache/alwayson/miner/$1"; shift; mkdir -p "$d" && cd "$d" && exec "$@""#;

pub fn spawn(ctx: &Ctx, coin: &str, bzminer: &str, args: &[String], sink: LineSink) -> std::io::Result<Proc> {
    let mut argv: Vec<&str> = vec!["-c", LAUNCH, "sh", coin, bzminer];
    argv.extend(args.iter().map(String::as_str));
    run_sh(ctx, &argv, sink, false)
}

/// Prints the watched pid, then lives exactly as long as that process does.
const WATCH: &str = r#"echo "AOPID $1"; while kill -0 "$1" 2>/dev/null; do sleep 2; done"#;

/// Watch an already-running BzMiner (takeover). The returned `Proc` exits when the miner does.
pub fn adopt(ctx: &Ctx, pid: u32, sink: LineSink) -> std::io::Result<Proc> {
    let pid = pid.to_string();
    run_sh(ctx, &["-c", WATCH, "sh", &pid], sink, true)
}

/// Stop an adopted BzMiner by pid: only if its executable is still a bzminer (pid reuse guard).
pub async fn kill_pid(ctx: &Ctx, pid: u32) -> bool {
    let script = format!(
        r#"p={pid}; e=$(readlink "/proc/$p/exe" 2>/dev/null) || exit 0
case "$e" in *bzminer*) ;; *) exit 0;; esac
kill -TERM "$p" 2>/dev/null; i=0
while [ $i -lt 16 ]; do kill -0 "$p" 2>/dev/null || {{ echo stopped; exit 0; }}; sleep 0.25; i=$((i+1)); done
kill -KILL "$p" 2>/dev/null; echo forced"#
    );
    let out = cmd::linux(ctx, &script, false, Duration::from_secs(15)).await;
    if !out.ok() {
        tracing::warn!("miner kill_pid failed: {} {}", out.code, out.stderr.trim());
    }
    out.stdout.contains("stopped") || out.stdout.contains("forced")
}

fn run_sh(ctx: &Ctx, argv: &[&str], sink: LineSink, adopted: bool) -> std::io::Result<Proc> {
    let mut c = cmd::linux_command(ctx, "sh", argv, false);
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c.spawn()?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let linux_pid = Arc::new(Mutex::new(None));
    let exit = Arc::new(Mutex::new(None));
    let (kill_tx, kill_rx) = oneshot::channel::<()>();
    {
        let (linux_pid, exit, sink) = (linux_pid.clone(), exit.clone(), sink.clone());
        tokio::spawn(async move {
            let r1 = stdout.map(|s| tokio::spawn(read_lines(s, "stdout", sink.clone(), Some(linux_pid.clone()))));
            let r2 = stderr.map(|s| tokio::spawn(read_lines(s, "stderr", sink.clone(), None)));
            let code = tokio::select! {
                r = child.wait() => r.ok().and_then(|s| s.code()).unwrap_or(-1),
                _ = kill_rx => {
                    let _ = child.start_kill();
                    child.wait().await.ok().and_then(|s| s.code()).unwrap_or(-1)
                }
            };
            for r in [r1, r2].into_iter().flatten() {
                let _ = tokio::time::timeout(Duration::from_secs(1), r).await;
            }
            *exit.lock() = Some(code);
        });
    }
    Ok(Proc { started_ms: ao_core::now_ms(), linux_pid, exit, adopted, kill: Some(kill_tx) })
}

async fn read_lines<R: AsyncRead + Unpin>(r: R, stream: &'static str, sink: LineSink, pid: Option<Arc<Mutex<Option<u32>>>>) {
    let mut lines = BufReader::new(r).split(b'\n');
    while let Ok(Some(bytes)) = lines.next_segment().await {
        let text = decode(&bytes);
        for part in text.split('\r') {
            let clean = strip_ansi(part);
            let t = clean.trim_end();
            if t.trim().is_empty() {
                continue;
            }
            if let (Some(p), Some(rest)) = (&pid, t.strip_prefix("AOPID ")) {
                *p.lock() = rest.trim().parse().ok();
                continue;
            }
            sink(stream, t);
        }
    }
}

fn decode(bytes: &[u8]) -> String {
    // wsl.exe's own messages are UTF-16LE; Linux program output is UTF-8.
    if bytes.len() >= 4 && bytes.iter().skip(1).step_by(2).take(64).filter(|b| **b == 0).count() > bytes.len().min(128) / 4 {
        let u16s: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes(*c)).collect();
        return String::from_utf16_lossy(&u16s).trim_start_matches('\u{feff}').to_string();
    }
    String::from_utf8_lossy(bytes).trim_start_matches('\u{feff}').to_string()
}

/// Remove ANSI escape sequences (colours, cursor movement) from a log line.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\u{1b}' {
            match it.peek() {
                Some('[') => {
                    it.next();
                    for d in it.by_ref() {
                        if ('@'..='~').contains(&d) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    it.next();
                    while let Some(d) = it.next() {
                        if d == '\u{7}' || (d == '\u{1b}' && it.peek() == Some(&'\\')) {
                            it.next_if_eq(&'\\');
                            break;
                        }
                    }
                }
                _ => {
                    it.next();
                }
            }
        } else if c != '\u{0}' {
            out.push(c);
        }
    }
    out
}

/// Kill our BzMiner processes on the Linux side (SIGTERM, then SIGKILL after ~4 s).
/// `coin = None` sweeps every coin (orphans from a previous agent run). Returns how many were found.
pub async fn sweep(ctx: &Ctx, coin: Option<&str>) -> usize {
    let marker = match coin {
        Some(c) if c.chars().all(|c| c.is_ascii_alphanumeric()) => format!("$HOME/.cache/alwayson/miner/{c}"),
        Some(_) => return 0,
        None => "$HOME/.cache/alwayson/miner/".to_string(),
    };
    // Scan /proc by cwd: this script's own shell never has the marker cwd, so it can't match itself.
    let script = format!(
        r#"m="{marker}"; pids=""
for d in /proc/[0-9]*; do c=$(readlink "$d/cwd" 2>/dev/null) || continue
  case "$c" in "$m"|"$m"/*|"$m"*) [ "${{d#/proc/}}" != "$$" ] && pids="$pids ${{d#/proc/}}";; esac
done
[ -z "$pids" ] && {{ echo "found 0"; exit 0; }}
set -- $pids; echo "found $#"
kill -TERM $pids 2>/dev/null
i=0; while [ $i -lt 16 ]; do alive=""; for p in $pids; do kill -0 "$p" 2>/dev/null && alive="$alive $p"; done
  [ -z "$alive" ] && exit 0; sleep 0.25; i=$((i+1)); done
kill -KILL $alive 2>/dev/null; echo forced"#
    );
    let out = cmd::linux(ctx, &script, false, Duration::from_secs(15)).await;
    if !out.ok() {
        tracing::warn!("miner sweep failed: {} {}", out.code, out.stderr.trim());
    }
    out.stdout.lines().find_map(|l| l.strip_prefix("found ")).and_then(|n| n.trim().parse().ok()).unwrap_or(0)
}

/// Is the BzMiner binary present and executable?
pub async fn binary_ok(ctx: &Ctx, path: &str) -> bool {
    let q = shell_quote(path);
    cmd::linux(ctx, &format!("test -x {q} && echo ok"), false, Duration::from_secs(15)).await.stdout.contains("ok")
}

/// `bzminer --list-algos` (dev fees).
pub async fn list_algos(ctx: &Ctx, path: &str) -> Option<serde_json::Value> {
    let c = cmd::linux_command(ctx, path, &["--list-algos", "--auto-update", "off"], false);
    let out = cmd::run_cmd(c, Duration::from_secs(30)).await;
    crate::bzminer::extract_json(&out.stdout)
}

pub fn shell_quote(s: &str) -> String {
    // `~/x` → "$HOME"/'x'
    if let Some(rest) = s.strip_prefix("~/") {
        return format!("\"$HOME\"/'{}'", rest.replace('\'', r"'\''"));
    }
    format!("'{}'", s.replace('\'', r"'\''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_ansi() {
        assert_eq!(strip_ansi("\u{1b}[32mOK\u{1b}[0m pool \u{1b}]0;title\u{7}x"), "OK pool x");
        assert_eq!(shell_quote("~/a b/it's"), r#""$HOME"/'a b/it'\''s'"#);
        assert_eq!(shell_quote("/x"), "'/x'");
    }
}
