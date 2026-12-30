use super::*;
use std::process::Stdio;
use tokio::{
    io::AsyncWriteExt,
    process::Command,
    sync::Mutex,
    time::{Duration, sleep, timeout},
};

#[derive(Deserialize, Copy, Clone)]
#[serde(rename_all = "lowercase")]
enum Action {
    Connect,
    Menu,
    Regular,
}

#[derive(Deserialize)]
pub(super) struct Request {
    email: String,
    device: String,
    action: Action,
    #[serde(default)]
    street: String,
    #[serde(default)]
    zip: String,
}

// UIAutomator owns a single foreground screen. Never interleave two workflows.
static ACTIVE: Mutex<Option<(String, String)>> = Mutex::const_new(None);

async fn drive(adb: &str, serial: &str, action: Action, data: &Value) -> ApiResult<Value> {
    let name = match action {
        Action::Connect => "connect",
        Action::Menu => "menu",
        Action::Regular => "regular",
    };
    let mut child = Command::new("python3")
        .args(["-I", "-c", include_str!("android.py"), adb, serial, name])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| ApiError::bad("Install Python 3 on the Android host"))?;
    child
        .stdin
        .take()
        .unwrap()
        .write_all(data.to_string().as_bytes())
        .await?;
    let output = timeout(Duration::from_secs(105), child.wait_with_output())
        .await
        .map_err(|_| ApiError::bad("Coffee Bean timed out. Check the app before retrying."))??;
    serde_json::from_slice(&output.stdout).map_err(|_| {
        ApiError::bad("Could not read Coffee Bean. Check the APK and Android connection.")
    })
}

pub(super) async fn run(
    State(ctx): State<Ctx>,
    Json(req): Json<Request>,
) -> ApiResult<Json<Value>> {
    let mut active = ACTIVE
        .try_lock()
        .map_err(|_| ApiError::Conflict("Android is busy".into()))?;
    let account = config(ctx.module_config("coffeebean"))
        .accounts
        .into_iter()
        .find(|a| a.email.eq_ignore_ascii_case(&req.email))
        .ok_or_else(|| ApiError::bad("Unknown Coffee Bean account"))?;
    let key = (req.device.clone(), account.email.clone());
    if matches!(req.action, Action::Connect) {
        *active = None;
    } else if active.as_ref() != Some(&key) {
        return Err(ApiError::bad("Reconnect to this Coffee Bean account first"));
    }
    let host = ctx.clone();
    let (adb, serial) =
        tokio::task::spawn_blocking(move || ao_extras::android::headless_device(&host, req.device))
            .await
            .map_err(ApiError::internal)??;
    let data = match req.action {
        Action::Connect => json!({"email":account.email,"password":account.password}),
        Action::Menu => json!({"street":req.street,"zip":req.zip}),
        Action::Regular => Value::Null,
    };
    let mut result = drive(&adb, &serial, req.action, &data).await?;
    if result["verify"] == true && matches!(req.action, Action::Connect) {
        for attempt in 0..3 {
            match verify_from_inbox(&ctx, &account).await {
                Ok(()) => break,
                Err(e) if attempt == 2 => return Err(e),
                Err(_) => sleep(Duration::from_secs(4)).await,
            }
        }
        result = drive(&adb, &serial, req.action, &data).await?;
        if result["verify"] == true {
            return Err(ApiError::bad(
                "Coffee Bean still requires email verification",
            ));
        }
    }
    if result["reward"].is_object() {
        *active = Some(key);
    }
    Ok(Json(result))
}
