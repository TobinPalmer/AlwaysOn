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
}
type CoffeeBeanConfig = Ledger<CoffeeBeanAccount>;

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
        json!({"email":self.email,"password":self.password,"first_name":self.first_name,"last_name":self.last_name,"birthday":self.birthday,"created_at":self.created_at,"location_id":if self.location_id == 0 { DEFAULT_LOCATION_ID } else { self.location_id }})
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
    data["total_created"] = json!(c.accounts.len() + c.deleted_accounts.len());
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

pub fn router() -> Router<Ctx> {
    Router::new()
        .route("/coffeebean", get(status))
        .route("/coffeebean/signup", post(signup))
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
