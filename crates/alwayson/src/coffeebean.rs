use crate::accounts::{Account, Ledger};
use crate::inbox::MailQuery;
use ao_core::{ApiError, ApiResult, Ctx};
use axum::{
    extract::{Query, State},
    routing::{delete, get, post},
    Json, Router,
};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;

const PUNCHH: &str = "https://mobileandroidcbtl.punchh.com/api2/mobile/users";
const DEFAULT_LOCATION_ID: u64 = 308877;
const CLIENT_ID: &str = "9149c33dcaf0e8088065c32157921c30a456be1715df9c8dbd5ffc49145fea64";
const HMAC_KEY: &str = "92e20e5a9db8a59dc6ac5b880e65d0e0fde4a4a29760dd6199a02de8b5d48184";

#[derive(Clone, Serialize, Deserialize, Default)]
struct CoffeeBeanAccount {
    email: String,
    password: String,
    #[serde(flatten)]
    mailbox: crate::mail::Mailbox,
    first_name: String,
    last_name: String,
    birthday: String,
    created_at: String,
    #[serde(default)]
    location_id: u64,
    #[serde(default)]
    device: String,
    #[serde(default)]
    device_reset_ms: i64,
}
type CoffeeBeanConfig = Ledger<CoffeeBeanAccount>;

// Account removal is archival. Only a successful OS reset releases a device.
fn in_use(c: &CoffeeBeanConfig, device: &str, reset_ms: i64) -> bool {
    c.history()
        .any(|a| !a.device.is_empty() && a.device == device && a.device_reset_ms == reset_ms)
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Legacy {
    email: String,
    password: String,
    mailbox_token: String,
    first_name: String,
    last_name: String,
    birthday: String,
    created_at: String,
}

#[derive(Deserialize)]
pub struct SignupRequest {
    pub first_name: String,
    pub last_name: String,
    pub email: Option<String>,
    pub password: Option<String>,
    pub birthday: String,
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub device_reset_ms: i64,
}

impl Account for CoffeeBeanAccount {
    const SERVICE: &'static str = "coffeebean";
    const NAME: &'static str = "Coffee Bean";
    type Legacy = Legacy;

    fn migrate(c: &mut Legacy) -> Option<Self> {
        (!c.email.is_empty()).then(|| CoffeeBeanAccount {
            email: std::mem::take(&mut c.email),
            password: std::mem::take(&mut c.password),
            mailbox: crate::mail::Mailbox::legacy(std::mem::take(&mut c.mailbox_token)),
            first_name: std::mem::take(&mut c.first_name),
            last_name: std::mem::take(&mut c.last_name),
            birthday: std::mem::take(&mut c.birthday),
            created_at: std::mem::take(&mut c.created_at),
            location_id: DEFAULT_LOCATION_ID,
            device: String::new(),
            device_reset_ms: 0,
        })
    }

    fn email(&self) -> &str {
        &self.email
    }
    fn created_at(&self) -> &str {
        &self.created_at
    }
    fn mailbox(&self) -> &crate::mail::Mailbox {
        &self.mailbox
    }
    fn public(&self) -> Value {
        json!({"email":self.email,"password":self.password,"first_name":self.first_name,"last_name":self.last_name,"birthday":self.birthday,"created_at":self.created_at,"location_id":if self.location_id == 0 { DEFAULT_LOCATION_ID } else { self.location_id },"device":self.device,"device_reset_ms":self.device_reset_ms})
    }
}

static WRITING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn signup(
    State(ctx): State<Ctx>,
    Json(input): Json<SignupRequest>,
) -> ApiResult<Json<Value>> {
    let password = input
        .password
        .clone()
        .unwrap_or_else(|| format!("Aa1!{}", &uuid::Uuid::new_v4().simple().to_string()[..16]));
    if input.first_name.trim().is_empty()
        || input.last_name.trim().is_empty()
        || password.len() < 8
        || input.birthday.trim().is_empty()
    {
        return Err(ApiError::bad(
            "First name, last name, birthday, and an 8-character password are required",
        ));
    }
    let _guard = WRITING
        .try_lock()
        .map_err(|_| ApiError::Conflict("A Coffee Bean account update is in progress".into()))?;
    let mut cfg = CoffeeBeanConfig::load(&ctx);
    let (device, device_reset_ms) = if input.device.is_empty() {
        (String::new(), 0)
    } else {
        let (device, _reservation) = ao_extras::android::reserve_for_signup(&ctx, &input.device)?;
        if !device.salt_straw_installed || device.last_reset_ms != input.device_reset_ms {
            return Err(ApiError::Conflict(
                "Device has changed or setup is incomplete. Refresh the device list.".into(),
            ));
        }
        if in_use(&cfg, &input.device, device.last_reset_ms) {
            return Err(ApiError::Conflict(
                "Finish this account and reset the device before creating another.".into(),
            ));
        }
        (input.device.clone(), device.last_reset_ms)
    };
    let (email, mailbox) = crate::mail::create(&ctx, input.email.as_deref()).await?;
    let body = json!({"user":{"first_name":input.first_name.clone(),"last_name":input.last_name.clone(),"email":email,"password":password,"password_confirmation":password,"terms_and_conditions":true,"birthday":input.birthday.clone()},"client":CLIENT_ID});
    let encoded = serde_json::to_string(&body).map_err(ApiError::from)?;
    let path = format!("/api2/mobile/users?client={CLIENT_ID}");
    let mut mac = Hmac::<Sha256>::new_from_slice(HMAC_KEY.as_bytes())
        .map_err(|e| ApiError::internal(e.to_string()))?;
    mac.update(format!("{path}{encoded}").as_bytes());
    let digest = hex::encode(mac.finalize().into_bytes());
    let res = ctx
        .http()
        .post(format!("{PUNCHH}?client={CLIENT_ID}"))
        .json(&body)
        .header("x-pch-digest", digest)
        .header("Content-Type", "application/json")
        .header("Accept-Language", "en")
        .header(
            "punchh-app-device-id",
            format!("cb{}", &uuid::Uuid::new_v4().simple().to_string()[..16]),
        )
        .header("User-Agent", "coffeebean/5.12.0/3957(Android)")
        .send()
        .await
        .map_err(ApiError::from)?;
    let status = res.status();
    let text = res.text().await.map_err(ApiError::from)?;
    if !status.is_success() {
        return Err(ApiError::bad(format!(
            "Coffee Bean signup failed ({status}): {}",
            text.chars().take(300).collect::<String>()
        )));
    }
    let a = CoffeeBeanAccount {
        email,
        password,
        mailbox,
        first_name: input.first_name,
        last_name: input.last_name,
        birthday: input.birthday,
        created_at: chrono::Utc::now().to_rfc3339(),
        location_id: DEFAULT_LOCATION_ID,
        device,
        device_reset_ms,
    };
    cfg.record(&ctx, a)
}
async fn delete_account(
    State(ctx): State<Ctx>,
    axum::extract::Path(email): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    let _guard = WRITING.lock().await;
    CoffeeBeanConfig::load(&ctx).archive(&ctx, &email)
}
async fn status(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let c = CoffeeBeanConfig::load(&ctx);
    let mut data = c.status(&ctx);
    data["archived_sessions"] = json!(c.deleted_accounts.iter()
        .filter(|a| !a.device.is_empty())
        .map(|a| json!({"device":a.device, "device_reset_ms":a.device_reset_ms}))
        .collect::<Vec<_>>());
    data["total_created"] = json!(c.accounts.len() + c.deleted_accounts.len());
    data["sign_in_screen"] = json!(ao_extras::android::SALT_SCREEN_AVAILABLE);
    Ok(Json(data))
}

pub(crate) fn counts(ctx: &Ctx) -> crate::stats::Counts {
    CoffeeBeanConfig::load(ctx).counts()
}

async fn mail(ctx: Ctx, q: MailQuery, latest: bool) -> ApiResult<Json<Value>> {
    let c = CoffeeBeanConfig::load(&ctx);
    let (_, data) = c.mail(&ctx, &q, latest).await?;
    Ok(Json(data))
}
async fn inbox(State(ctx): State<Ctx>, Query(q): Query<MailQuery>) -> ApiResult<Json<Value>> {
    mail(ctx, q, false).await
}
async fn latest_email(
    State(ctx): State<Ctx>,
    Query(q): Query<MailQuery>,
) -> ApiResult<Json<Value>> {
    mail(ctx, q, true).await
}


#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApkRequest {
    device: String,
    device_reset_ms: i64,
}

/// Open the Coffee Bean app on a registered emulator.
async fn open_apk(
    State(ctx): State<Ctx>,
    Json(i): Json<ApkRequest>,
) -> ApiResult<Json<ao_extras::android::Instance>> {
    ao_extras::android::open_coffee_bean(ctx, i.device, i.device_reset_ms)
        .await
        .map(Json)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum ScreenAction {
    Navigate,
    FillEmail,
    /// Navigate, fill email and password and click the login button.
    Auto,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScreenRequest {
    device: String,
    device_reset_ms: i64,
    email: String,
    action: ScreenAction,
}

impl ScreenRequest {
    fn account<'a>(&self, c: &'a CoffeeBeanConfig) -> ApiResult<&'a CoffeeBeanAccount> {
        c.accounts
            .iter()
            .find(|a| {
                !self.device.is_empty()
                    && self.device == a.device
                    && self.device_reset_ms == a.device_reset_ms
                    && !self.email.is_empty()
                    && self.email == a.email
            })
            .ok_or_else(|| {
                ApiError::Conflict("This device session changed. Refresh Coffee Bean.".into())
            })
    }
}

/// Run the temporary Android helper against the Coffee Bean sign-in form.
async fn sign_in_screen(
    State(ctx): State<Ctx>,
    Json(req): Json<ScreenRequest>,
) -> ApiResult<Json<Value>> {
    // Finish removing the temporary helper even if the phone disconnects.
    tokio::spawn(async move {
        let _guard = WRITING
            .try_lock()
            .map_err(|_| ApiError::Conflict("Account update in progress.".into()))?;
        let c = CoffeeBeanConfig::load(&ctx);
        let account = req.account(&c)?;
        let navigate = matches!(req.action, ScreenAction::Navigate);
        ao_extras::android::coffee_screen(
            &ctx,
            &account.device,
            account.device_reset_ms,
            (!navigate).then_some((account.email.as_str(), account.password.as_str())),
            matches!(req.action, ScreenAction::Auto),
        )
        .await
        .map(Json)
    })
    .await
    .map_err(|_| ApiError::internal("The Android shortcut was interrupted."))?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenAccount {
    email: String,
    device: String,
    device_reset_ms: i64,
}

impl OpenAccount {
    fn select<'a>(
        &self,
        config: &'a mut CoffeeBeanConfig,
    ) -> ApiResult<&'a mut CoffeeBeanAccount> {
        let occupied = in_use(config, &self.device, self.device_reset_ms);
        let account = config
            .accounts
            .iter_mut()
            .find(|a| !self.email.is_empty() && a.email == self.email)
            .ok_or_else(|| ApiError::NotFound("Saved account not found.".into()))?;
        if account.device == self.device && account.device_reset_ms == self.device_reset_ms {
            return Ok(account);
        }
        if occupied {
            return Err(ApiError::Conflict(
                "That phone already has an account. Refresh and choose another phone.".into(),
            ));
        }
        account.device.clone_from(&self.device);
        account.device_reset_ms = self.device_reset_ms;
        Ok(account)
    }
}

/// Reopen a saved account on a phone: bind the session and launch the app.
async fn open_account(
    State(ctx): State<Ctx>,
    Json(req): Json<OpenAccount>,
) -> ApiResult<Json<Value>> {
    tokio::spawn(async move {
        let _guard = WRITING
            .try_lock()
            .map_err(|_| ApiError::Conflict("Account update in progress.".into()))?;
        let mut saved = CoffeeBeanConfig::load(&ctx);
        let account = req.select(&mut saved)?;
        let live =
            ao_extras::android::open_coffee_bean(ctx.clone(), req.device, req.device_reset_ms)
                .await?;
        let response = json!({"instance": live, "account": account.public()});
        saved.save(&ctx)?;
        Ok(Json(response))
    })
    .await
    .map_err(|_| ApiError::internal("Could not confirm app launch. Refresh Coffee Bean."))?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenVerification {
    message_id: Option<String>,
    device: String,
    device_reset_ms: i64,
}

/// Verify in the background and finish sign-in on the original emulator. The link
/// is re-derived server-side from the inbox; the client never supplies a URL.
async fn open_verification(
    State(ctx): State<Ctx>,
    Json(req): Json<OpenVerification>,
) -> ApiResult<Json<Value>> {
    let c = CoffeeBeanConfig::load(&ctx);
    let account = c
        .accounts
        .iter()
        .find(|a| {
            !req.device.is_empty()
                && a.device == req.device
                && a.device_reset_ms == req.device_reset_ms
        })
        .ok_or_else(|| {
            ApiError::Conflict("This device session changed. Refresh Coffee Bean.".into())
        })?
        .clone();
    // A refresh already archived the message. Read it from this account only,
    // without waiting on another mailbox sync or accepting a client URL.
    let query = MailQuery {
        email: Some(account.email.clone()),
        id: req.message_id,
    };
    let (_, data) = c.mail(&ctx, &query, false).await?;
    let link = if query.id.is_some() {
        &data["verification_link"]
    } else {
        &data["verification"]["href"]
    };
    let href = link.as_str().and_then(crate::inbox::verification_url)
        .ok_or_else(|| ApiError::bad("No verification link yet. Refresh the inbox and try again."))?;
    // Complete cleanup and sign-in even if the PWA disconnects mid-request.
    tokio::spawn(async move {
        let _guard = WRITING.try_lock()
            .map_err(|_| ApiError::Conflict("Account update in progress.".into()))?;
        let saved = CoffeeBeanConfig::load(&ctx);
        let active = saved.accounts.iter().find(|a| {
            a.email == account.email && a.device == account.device
                && a.device_reset_ms == account.device_reset_ms
        }).ok_or_else(|| ApiError::Conflict("The Coffee Bean account changed. Refresh and try again.".into()))?;
        ao_extras::android::verify_coffee(
            &ctx, &active.device, active.device_reset_ms, &href, &active.email, &active.password,
        ).await.map(Json)
    }).await.map_err(|_| ApiError::internal("Coffee Bean verification was interrupted."))?
}

pub fn router() -> Router<Ctx> {
    Router::new()
        .route("/coffeebean", get(status))
        .route("/coffeebean/signup", post(signup))
        .route("/coffeebean/apk", post(open_apk))
        .route("/coffeebean/sign-in-screen", post(sign_in_screen))
        .route("/coffeebean/open-account", post(open_account))
        .route("/coffeebean/open-verification", post(open_verification))
        .route("/coffeebean/inbox", get(inbox))
        .route("/coffeebean/latest-email", get(latest_email))
        .route("/coffeebean/accounts/{email}", delete(delete_account))
}

#[tokio::test]
async fn migrated_accounts_keep_their_inbox_and_archive_across_restarts() {
    let fixture = crate::test_data::TestData::new();
    let ctx = fixture.open();
    ctx.save_module_config(
        "coffeebean",
        &json!({
            "email":"old@example.test", "mailbox_token":"private-token", "domain":"stale.test"
        }),
    )
    .unwrap();
    let mut ledger = CoffeeBeanConfig::load(&ctx);
    assert_eq!(ledger.next_number, 4);
    assert!(ledger.accounts[0].mailbox.configured());
    let Json(created) = ledger
        .record(
            &ctx,
            CoffeeBeanAccount {
                email: "new@example.test".into(),
                mailbox: serde_json::from_value(json!({"dropmail_restore_key":"private-key"}))
                    .unwrap(),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(created["next_number"], 5);
    assert_ne!(created["domain"], "stale.test");
    assert!(!created.to_string().contains("private-key"));
    let Json(result) = ledger.archive(&ctx, "OLD@example.test").unwrap();
    assert_eq!(result["backup_count"], 1);
    let reopened = fixture.open();
    let ledger = CoffeeBeanConfig::load(&reopened);
    assert_eq!(ledger.next_number, 5);
    assert_eq!(ledger.accounts.len(), 1);
    assert_eq!(ledger.deleted_accounts.len(), 1);
    assert!(ledger.history().all(|a| a.mailbox.configured()));
    assert!(!ledger.status(&reopened).to_string().contains("private-"));
    let query = MailQuery {
        email: Some("old@example.test".into()),
        id: None,
    };
    assert!(matches!(
        ledger.mail(&reopened, &query, false).await,
        Err(ApiError::NotFound(_))
    ));
}
