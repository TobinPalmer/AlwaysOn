use crate::auth::{self, AuthedDevice};
use ao_core::{ApiError, ApiResult, Ctx};
use axum::{extract::State, Extension, Json};
use serde_json::{json, Value};
use std::{
    ffi::CString,
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    process::{Command, Stdio},
    sync::Mutex,
};

extern "C" {
    fn ao_permission(key: *const std::ffi::c_char, ask: bool) -> i32;
}

const PANES: &[(&str, &str)] = &[
    (
        "notifications",
        "com.apple.Notifications-Settings.extension",
    ),
    (
        "accessibility",
        "com.apple.preference.security?Privacy_Accessibility",
    ),
    (
        "screen",
        "com.apple.preference.security?Privacy_ScreenCapture",
    ),
    ("camera", "com.apple.preference.security?Privacy_Camera"),
    (
        "microphone",
        "com.apple.preference.security?Privacy_Microphone",
    ),
    (
        "bluetooth",
        "com.apple.preference.security?Privacy_Bluetooth",
    ),
    (
        "location",
        "com.apple.preference.security?Privacy_LocationServices",
    ),
    ("events", "com.apple.preference.security?Privacy_Automation"),
    (
        "spotify",
        "com.apple.preference.security?Privacy_Automation",
    ),
    ("music", "com.apple.preference.security?Privacy_Automation"),
    ("finder", "com.apple.preference.security?Privacy_Automation"),
    (
        "network",
        "com.apple.preference.security?Privacy_LocalNetwork",
    ),
    (
        "files",
        "com.apple.preference.security?Privacy_FilesAndFolders",
    ),
];

fn notification_binary() -> anyhow::Result<std::path::PathBuf> {
    static INSTALL: Mutex<()> = Mutex::new(());
    let _guard = INSTALL.lock().unwrap();
    let app = ao_core::paths::Paths::discover()
        .data
        .join("AlwaysOn Notifications.app");
    let exe = app.join("Contents/MacOS/Notifications");
    let bytes = include_bytes!(concat!(env!("OUT_DIR"), "/Notifications"));
    // Signing changes the executable. Keep its source fingerprint separately.
    let stamp = app.with_extension("version");
    use sha2::{Digest, Sha256};
    let hash = hex::encode(Sha256::digest(bytes));
    if !exe.is_file() || fs::read_to_string(&stamp).ok().as_ref() != Some(&hash) {
        fs::create_dir_all(exe.parent().unwrap())?;
        fs::write(
            app.join("Contents/Info.plist"),
            include_str!("../platform/macos/Notifications.plist"),
        )?;
        let tmp = exe.with_extension("tmp");
        fs::write(&tmp, bytes)?;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755))?;
        fs::rename(tmp, &exe)?;
        anyhow::ensure!(
            Command::new("/usr/bin/codesign")
                .args(["--force", "--sign", "-"])
                .arg(&app)
                .output()?
                .status
                .success(),
            "Could not register the notification app"
        );
        fs::write(stamp, hash)?;
    }
    Ok(exe)
}
pub fn notification(op: &str, title: &str, body: &str) -> anyhow::Result<String> {
    let mut child = Command::new(notification_binary()?)
        .arg(op)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(&json!({"title":title,"body":body}))?)?;
    let output = child.wait_with_output()?;
    let message = String::from_utf8_lossy(&output.stdout).trim().to_string();
    anyhow::ensure!(
        output.status.success(),
        "{}",
        if message.is_empty() {
            "Could not reach Mac Notification Center"
        } else {
            &message
        }
    );
    Ok(message)
}
fn check(key: &str, ask: bool) -> String {
    match key {
        "notifications" => {
            return notification(if ask { "request" } else { "status" }, "", "")
                .unwrap_or_else(|e| e.to_string())
        }
        "network" | "files" => return "Review in Settings".into(),
        _ => {}
    }
    let key = CString::new(key).unwrap();
    match unsafe { ao_permission(key.as_ptr(), ask) } {
        0 => "Not requested",
        1 => "Allowed",
        3 => "Open app first",
        _ => "Review in Settings",
    }
    .into()
}

pub async fn permissions(
    State(ctx): State<Ctx>,
    Extension(device): Extension<AuthedDevice>,
    Json(input): Json<Value>,
) -> ApiResult<Json<Value>> {
    if !auth::can_issue(&ctx, &device.id) {
        return Err(ApiError::Unauthorized);
    }
    tokio::task::spawn_blocking(move || {
        if input["action"] == "status" {
            let m: serde_json::Map<String, Value> = PANES
                .iter()
                .map(|(key, _)| (key.to_string(), json!(check(key, false))))
                .collect();
            return Ok(Json(Value::Object(m)));
        }
        let &(key, pane) = PANES
            .iter()
            .find(|(k, _)| input["key"] == *k)
            .ok_or_else(|| ApiError::bad("Unknown Mac permission"))?;
        match input["action"].as_str() {
            Some("request") => Ok(Json(json!({"status":check(key,true)}))),
            Some("open") => {
                let result = Command::new("/usr/bin/open")
                    .arg(format!("x-apple.systempreferences:{pane}"))
                    .status()?;
                if !result.success() {
                    return Err(ApiError::bad("Could not open System Settings"));
                }
                Ok(Json(json!({"ok":true})))
            }
            _ => Err(ApiError::bad("Use status, request or open")),
        }
    })
    .await
    .map_err(ApiError::internal)?
}
