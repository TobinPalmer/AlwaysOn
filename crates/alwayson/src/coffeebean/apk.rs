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
    Prepare,
    Payment,
    Logout,
    Menu,
    Regular,
    Apply,
    Checkout,
    Browse,
    More,
    Cart,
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
    #[serde(default)]
    drink: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    review: String,
    #[serde(default)]
    clear: bool,
}

// UIAutomator owns a single foreground screen. Never interleave two workflows.
type Selection = (String, String, String, String);
static ACTIVE: Mutex<Option<Selection>> = Mutex::const_new(None);

async fn drive(adb: &str, serial: &str, action: Action, data: &Value) -> ApiResult<Value> {
    let name = match action {
        Action::Connect => "connect",
        Action::Prepare => "prepare",
        Action::Payment => "payment",
        Action::Logout => "logout",
        Action::Menu => "menu",
        Action::Regular => "regular",
        Action::Apply => "apply",
        Action::Checkout => "checkout",
        Action::Browse => "browse",
        Action::More => "more",
        Action::Cart => "cart",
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
    let output = timeout(
        Duration::from_secs(if matches!(action, Action::Prepare) {
            420
        } else {
            165
        }),
        child.wait_with_output(),
    )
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
    if matches!(req.action, Action::Prepare | Action::Payment) {
        return Err(ApiError::bad("Use the order endpoint"));
    }
    let account = config(ctx.module_config("coffeebean"))
        .accounts
        .into_iter()
        .find(|a| a.email.eq_ignore_ascii_case(&req.email))
        .ok_or_else(|| ApiError::bad("Unknown Coffee Bean account"))?;
    let (street, zip) = if req.street.is_empty() && req.zip.is_empty() {
        ("1312 Third St Promenade".to_owned(), "90401".to_owned())
    } else {
        (req.street, req.zip)
    };
    let key = (
        req.device.clone(),
        account.email.clone(),
        street.clone(),
        zip.clone(),
    );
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
        _ => json!({"street":street,"zip":zip,"drink":req.drink,
                     "category":req.category,"review":req.review}),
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
        let mut menu = drive(
            &adb,
            &serial,
            Action::Menu,
            &json!({"street":street,"zip":zip,"clear":req.clear}),
        )
        .await?;
        if menu["drinks"].is_array() {
            *active = Some(key);
        }
        menu["reward"] = result["reward"].take();
        result = menu;
    }
    if result["checkout"] == true || result["signedOut"] == true {
        *active = None;
    }
    Ok(Json(result))
}

// Signup itself creates a saved account. Leave Android logged out until the
// user selects Log in, which checks the actual account again on the device.
pub(super) async fn before_signup(ctx: &Ctx) -> ApiResult<()> {
    let mut active = ACTIVE
        .try_lock()
        .map_err(|_| ApiError::Conflict("Android is busy".into()))?;
    let Some((device, ..)) = active.as_ref() else {
        return Ok(());
    };
    let host = ctx.clone();
    let id = device.clone();
    let (adb, serial) =
        tokio::task::spawn_blocking(move || ao_extras::android::headless_device(&host, id))
            .await
            .map_err(ApiError::internal)??;
    let result = drive(&adb, &serial, Action::Logout, &Value::Null).await?;
    if result["signedOut"] != true {
        return Err(ApiError::bad(
            "Could not log out the active Coffee Bean account before signup",
        ));
    }
    *active = None;
    Ok(())
}

use crate::auth::AuthedDevice;
use axum::Extension;

#[derive(Deserialize)]
pub(super) struct Pick {
    device: String,
    email: String,
    drink: String,
    category: String,
    street: String,
    zip: String,
}

static LAST_ORDER: Mutex<Option<(String, Value)>> = Mutex::const_new(None);

pub(super) async fn latest(Extension(phone): Extension<AuthedDevice>) -> Json<Value> {
    let current = LAST_ORDER.lock().await;
    Json(
        current
            .as_ref()
            .filter(|(id, _)| *id == phone.id)
            .map(|(_, state)| state.clone())
            .unwrap_or(Value::Null),
    )
}

// Hold the Android lock for the entire job, even after the phone disconnects.
pub(super) async fn prepare(
    State(ctx): State<Ctx>,
    Extension(phone): Extension<AuthedDevice>,
    Json(pick): Json<Pick>,
) -> ApiResult<Json<Value>> {
    let mut guard = ACTIVE
        .try_lock()
        .map_err(|_| ApiError::Conflict("Android is already busy".into()))?;
    if !config(ctx.module_config("coffeebean"))
        .accounts
        .iter()
        .any(|a| a.email == pick.email)
        || pick.drink.trim().is_empty()
        || pick.category.is_empty()
        || pick.street.is_empty()
        || pick.zip.len() < 5
    {
        return Err(ApiError::bad(
            "Choose a saved account, pickup store and drink",
        ));
    }
    let data = json!({"email":pick.email, "street":pick.street, "zip":pick.zip,
        "category":pick.category, "drink":pick.drink});
    let mut state = json!({"running":true, "device":pick.device, "drink":pick.drink,
        "street":pick.street, "category":pick.category, "id":uuid::Uuid::new_v4().to_string()});
    *LAST_ORDER.lock().await = Some((phone.id.clone(), state.clone()));
    let reply = state.clone();
    tokio::spawn(async move {
        let host = ctx.clone();
        let mut target = None;
        let result: ApiResult<Value> = async {
            let (adb, serial) = tokio::task::spawn_blocking(move || {
                ao_extras::android::headless_device(&host, pick.device)
            })
            .await
            .map_err(ApiError::internal)??;
            let output = drive(&adb, &serial, Action::Prepare, &data).await?;
            target = Some((adb, serial));
            Ok(output)
        }
        .await;
        let output = result.unwrap_or_else(|e| json!({"error":e.to_string()}));
        state["running"] = json!(false);
        state["result"] = output;
        *LAST_ORDER.lock().await = Some((phone.id.clone(), state.clone()));
        *guard = None;
        if let Some((adb, serial)) = target {
            finish_payment(&ctx, &phone.id, state, &adb, &serial).await;
        }
    });
    Ok(Json(reply))
}

#[derive(Deserialize)]
pub(super) struct Watch {
    device: String,
}

// Attach to an already-open merchant form, including after a host restart.
pub(super) async fn watch_payment(
    State(ctx): State<Ctx>,
    Extension(phone): Extension<AuthedDevice>,
    Json(request): Json<Watch>,
) -> ApiResult<Json<Value>> {
    let guard = ACTIVE
        .try_lock()
        .map_err(|_| ApiError::Conflict("Android is already busy".into()))?;
    let host = ctx.clone();
    let device = request.device.clone();
    let (adb, serial) =
        tokio::task::spawn_blocking(move || ao_extras::android::headless_device(&host, device))
            .await
            .map_err(ApiError::internal)??;
    if drive(&adb, &serial, Action::Payment, &Value::Null).await?["payment"] != "entry" {
        return Err(ApiError::bad(
            "Open Add New Credit/Debit Card in Coffee Bean first.",
        ));
    }
    let state = json!({"running":false, "device":request.device, "drink":"Coffee Bean",
        "id":uuid::Uuid::new_v4().to_string(), "result":{"payment":"entry"}});
    *LAST_ORDER.lock().await = Some((phone.id.clone(), state.clone()));
    let response = state.clone();
    tokio::spawn(async move {
        finish_payment(&ctx, &phone.id, state, &adb, &serial).await;
        drop(guard);
    });
    Ok(Json(response))
}

async fn finish_payment(ctx: &Ctx, phone: &str, mut state: Value, adb: &str, serial: &str) {
    if state["result"]["payment"] == "entry" {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(900);
        let mut away = 0;
        while tokio::time::Instant::now() < deadline {
            sleep(Duration::from_secs(10)).await;
            if let Ok(status) = drive(adb, serial, Action::Payment, &Value::Null).await {
                if status["payment"] == "entry" {
                    away = 0;
                    continue;
                }
                if status["payment"] == "ready" {
                    state["result"]["payment"] = json!("ready");
                    state["result"]["total"] = json!("$0.00");
                    state["result"]["zero"] = json!(true);
                    break;
                }
                away += 1;
                if away >= 3 {
                    break;
                }
            }
        }
        if state["result"]["payment"] != "ready" {
            state["result"]["payment"] = json!("unconfirmed");
            state["result"]["error"] =
                json!("Payment was not confirmed. Review Coffee Bean manually.");
        }
        *LAST_ORDER.lock().await = Some((phone.to_owned(), state.clone()));
    }
    if state["result"]["payment"] != "ready" || state["result"]["total"] != "$0.00" {
        return;
    }
    let name = state["drink"].as_str().unwrap_or("Coffee Bean");
    let body = format!("{name} · $0.00 verified. Ready for final checkout. No order placed.");
    let sent = crate::push::coffee_ready(ctx, phone, body).await;
    if let Some((_, last)) = LAST_ORDER.lock().await.as_mut() {
        if last["id"] == state["id"] {
            last["notified"] = json!(sent);
        }
    }
}
