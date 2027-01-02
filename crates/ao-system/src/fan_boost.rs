//! A separate, short-lived helper owns maximum cooling. Closing its input (including
//! when the agent exits) or reaching the hard deadline returns control to macOS.
use crate::{platform::smc::Smc, util::blocking};
use ao_core::{now_ms, ApiError, ApiResult};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::Duration,
};

pub fn helper(minutes: u64) -> Result<(), String> {
    if !(1..=60).contains(&minutes) {
        return Err("Use 1–60 minutes".into());
    }
    let smc = Smc::get().ok_or("AppleSMC unavailable")?;
    let limits = smc.limits()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = std::io::stdin().read(&mut [0u8; 1]);
        let _ = tx.send(());
    });
    smc.max_cooling(&limits)?;
    if writeln!(std::io::stdout(), "ready").is_ok() {
        let _ = rx.recv_timeout(Duration::from_secs(minutes * 60));
    }
    smc.restore(limits.len())
}

struct Session {
    process: Child,
    until: i64,
    minutes: u64,
}
static SESSION: Mutex<Option<Session>> = Mutex::new(None);
pub(crate) fn supported() -> bool {
    Smc::get().is_some_and(|s| s.limits().is_ok())
}

fn change(command: Option<u64>) -> ApiResult<Value> {
    let mut slot = SESSION.lock().map_err(ApiError::internal)?;
    if let Some(session) = slot.as_mut() {
        if let Some(status) = session.process.try_wait()? {
            *slot = None;
            if !status.success() {
                return Err(ApiError::bad(
                    "Check Mac fan control. Automatic restore was not confirmed.",
                ));
            }
        }
    }
    match command {
        Some(0) => {
            if let Some(mut session) = slot.take() {
                drop(session.process.stdin.take());
                if !session.process.wait()?.success() {
                    return Err(ApiError::bad("Could not confirm automatic cooling"));
                }
            }
        }
        Some(minutes) => {
            if minutes > 60 {
                return Err(ApiError::bad("Maximum duration is 60 minutes"));
            }
            if slot.is_some() {
                return Err(ApiError::Conflict("Stop the current boost first".into()));
            }
            if !supported() {
                return Err(ApiError::unsupported("Mac fan boost"));
            }
            let mut process = Command::new("/usr/bin/sudo")
                .arg("-n")
                .arg(std::env::current_exe()?)
                .arg("fan-helper")
                .arg(minutes.to_string())
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()?;
            let mut line = String::new();
            BufReader::new(process.stdout.take().unwrap()).read_line(&mut line)?;
            if line.trim() != "ready" {
                drop(process.stdin.take());
                let err = process.wait_with_output()?.stderr;
                return Err(ApiError::bad(format!(
                    "Fan Boost needs permission to control AppleSMC. {}",
                    String::from_utf8_lossy(&err).trim()
                )));
            }
            *slot = Some(Session {
                process,
                minutes,
                until: now_ms() + minutes as i64 * 60000,
            });
        }
        None => {}
    }
    let s = slot.as_ref();
    Ok(json!({"active":s.is_some(),"minutes":s.map(|x|x.minutes),"until_ms":s.map(|x|x.until)}))
}
#[derive(Deserialize)]
pub(crate) struct Request {
    minutes: u64,
}
pub(crate) async fn get_state() -> ApiResult<Json<Value>> {
    blocking(|| change(None)).await.map(Json)
}
pub(crate) async fn start(Json(b): Json<Request>) -> ApiResult<Json<Value>> {
    if b.minutes == 0 {
        return Err(ApiError::bad("Use 1–60 minutes"));
    }
    blocking(move || change(Some(b.minutes))).await.map(Json)
}
pub(crate) async fn stop() -> ApiResult<Json<Value>> {
    blocking(|| change(Some(0))).await.map(Json)
}
