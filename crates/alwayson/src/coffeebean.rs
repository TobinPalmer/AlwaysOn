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

const DUCKMAIL: &str = "https://api.duckmail.sbs";
const PUNCHH: &str = "https://mobileandroidcbtl.punchh.com/api2/mobile/users";
const DEFAULT_LOCATION_ID: u64 = 308877;
const CLIENT_ID: &str = "9149c33dcaf0e8088065c32157921c30a456be1715df9c8dbd5ffc49145fea64";
const HMAC_KEY: &str = "92e20e5a9db8a59dc6ac5b880e65d0e0fde4a4a29760dd6199a02de8b5d48184";
const DEFAULT_DOMAIN: &str = "niceground.shop";

#[derive(Clone, Serialize, Deserialize, Default)]
struct CoffeeBeanAccount {
    email: String,
    password: String,
    mailbox_token: String,
    first_name: String,
    last_name: String,
    birthday: String,
    created_at: String,
    #[serde(default)]
    location_id: u64,
}
#[derive(Clone, Serialize, Deserialize, Default)]
struct CoffeeBeanConfig {
    #[serde(default)]
    accounts: Vec<CoffeeBeanAccount>,
    #[serde(default)]
    deleted_accounts: Vec<CoffeeBeanAccount>,
    #[serde(default = "default_next")]
    next_number: u64,
    #[serde(default = "default_domain")]
    domain: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    mailbox_token: String,
    #[serde(default)]
    first_name: String,
    #[serde(default)]
    last_name: String,
    #[serde(default)]
    birthday: String,
    #[serde(default)]
    created_at: String,
}
fn default_next() -> u64 {
    3
}
fn default_domain() -> String {
    DEFAULT_DOMAIN.into()
}
#[derive(Deserialize)]
pub struct SignupRequest {
    pub first_name: String,
    pub last_name: String,
    pub email: Option<String>,
    pub password: Option<String>,
    pub birthday: String,
}

fn config(mut c: CoffeeBeanConfig) -> CoffeeBeanConfig {
    if c.accounts.is_empty() && !c.email.is_empty() {
        c.accounts.push(CoffeeBeanAccount {
            email: std::mem::take(&mut c.email),
            password: std::mem::take(&mut c.password),
            mailbox_token: std::mem::take(&mut c.mailbox_token),
            first_name: std::mem::take(&mut c.first_name),
            last_name: std::mem::take(&mut c.last_name),
            birthday: std::mem::take(&mut c.birthday),
            created_at: std::mem::take(&mut c.created_at),
            location_id: DEFAULT_LOCATION_ID,
        });
        c.next_number = c.next_number.max(4);
    }
    if c.domain.trim().is_empty() {
        c.domain = DEFAULT_DOMAIN.into();
    }
    c.next_number = c.next_number.max(3);
    c
}
fn public_account(a: &CoffeeBeanAccount) -> Value {
    json!({"email":a.email,"password":a.password,"first_name":a.first_name,"last_name":a.last_name,"birthday":a.birthday,"created_at":a.created_at,"location_id":if a.location_id == 0 { DEFAULT_LOCATION_ID } else { a.location_id }})
}

async fn duck<T: serde::de::DeserializeOwned>(
    ctx: &Ctx,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
    token: Option<&str>,
) -> ApiResult<T> {
    let mut r = ctx
        .http()
        .request(method, format!("{DUCKMAIL}{path}"))
        .header("Accept", "application/json");
    if let Some(t) = token {
        r = r.bearer_auth(t);
    }
    if let Some(b) = body {
        r = r.json(&b);
    }
    let res = r.send().await.map_err(ApiError::from)?;
    let status = res.status();
    let text = res.text().await.map_err(ApiError::from)?;
    if !status.is_success() {
        return Err(ApiError::internal(format!(
            "DuckMail HTTP {status}: {text}"
        )));
    }
    serde_json::from_str(&text).map_err(ApiError::from)
}
async fn available_domains(ctx: &Ctx, preferred: &str) -> Vec<String> {
    let mut out = vec![preferred.to_owned()];
    if let Ok(v) = duck::<Value>(ctx, reqwest::Method::GET, "/domains", None, None).await {
        if let Some(xs) = v.get("hydra:member").and_then(Value::as_array) {
            for x in xs {
                if let Some(d) = x.get("domain").and_then(Value::as_str) {
                    if !out.iter().any(|v| v == d) {
                        out.push(d.into());
                    }
                }
            }
        }
    }
    out
}
async fn create_mailbox(ctx: &Ctx, email: &str) -> ApiResult<String> {
    let pass = uuid::Uuid::new_v4().to_string();
    duck::<Value>(
        ctx,
        reqwest::Method::POST,
        "/accounts",
        Some(json!({"address":email,"password":pass})),
        None,
    )
    .await?;
    let token: Value = duck(
        ctx,
        reqwest::Method::POST,
        "/token",
        Some(json!({"address":email,"password":pass})),
        None,
    )
    .await?;
    Ok(token
        .get("token")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::internal("DuckMail token missing"))?
        .into())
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
    let mut cfg = config(ctx.module_config("coffeebean"));
    let explicit = input
        .email
        .map(|e| e.trim().to_owned())
        .filter(|e| !e.is_empty());
    let (email, mailbox_token, domain, used) = if let Some(e) = explicit {
        (
            e.clone(),
            create_mailbox(&ctx, e.trim()).await?,
            cfg.domain.clone(),
            0,
        )
    } else {
        let mut found = None;
        for d in available_domains(&ctx, &cfg.domain).await {
            for n in cfg.next_number..cfg.next_number + 100 {
                let e = format!("cb{n}@{d}");
                if let Ok(t) = create_mailbox(&ctx, &e).await {
                    found = Some((e, t, d, n - cfg.next_number));
                    break;
                }
            }
            if found.is_some() {
                break;
            }
        }
        found.ok_or_else(|| {
            ApiError::bad("DuckMail could not create an inbox on any available domain")
        })?
    };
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
        .header("punchh-app-device-id", format!("cb{}", &uuid::Uuid::new_v4().simple().to_string()[..16]))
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
        mailbox_token,
        first_name: input.first_name,
        last_name: input.last_name,
        birthday: input.birthday,
        created_at: chrono::Utc::now().to_rfc3339(),
        location_id: DEFAULT_LOCATION_ID,
    };
    cfg.accounts.push(a.clone());
    cfg.domain = domain;
    cfg.next_number = cfg.next_number + used + 1;
    ctx.save_module_config("coffeebean", &cfg)
        .map_err(ApiError::internal)?;
    Ok(Json(
        json!({"account":public_account(&a),"domain":cfg.domain,"next_number":cfg.next_number}),
    ))
}
async fn delete_account(
    State(ctx): State<Ctx>,
    axum::extract::Path(email): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    let _guard = WRITING.lock().await;
    let mut c = config(ctx.module_config("coffeebean"));
    let i = c
        .accounts
        .iter()
        .position(|a| a.email.eq_ignore_ascii_case(&email))
        .ok_or_else(|| ApiError::NotFound("Coffee Bean account not found".into()))?;
    let removed = c.accounts.remove(i);
    c.deleted_accounts.push(removed);
    ctx.save_module_config("coffeebean", &c)
        .map_err(ApiError::internal)?;
    Ok(Json(
        json!({"ok": true, "email": email, "backup_count": c.deleted_accounts.len()}),
    ))
}
async fn status(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let c = config(ctx.module_config("coffeebean"));
    Ok(Json(json!({
        "accounts": c.accounts.iter().map(public_account).collect::<Vec<_>>(),
        "total_created": c.accounts.len() + c.deleted_accounts.len(),
        "domain": c.domain,
        "next_number": c.next_number,
    })))
}

pub(crate) fn counts(ctx: &Ctx) -> crate::stats::Counts {
    let c = config(ctx.module_config("coffeebean"));
    crate::stats::counts(
        c.accounts
            .iter()
            .chain(&c.deleted_accounts)
            .map(|a| a.created_at.as_str()),
    )
}

async fn mail(ctx: Ctx, q: MailQuery, latest: bool) -> ApiResult<Json<Value>> {
    let c = config(ctx.module_config("coffeebean"));
    let account = match q.email {
        Some(email) => c.accounts.iter().find(|a| a.email == email),
        None => c.accounts.first(),
    }
    .ok_or_else(|| ApiError::NotFound("Account not found".into()))?;
    crate::inbox::inbox(
        &ctx,
        "coffeebean",
        &account.email,
        &account.mailbox_token,
        q.id.as_deref(),
        latest,
    )
    .await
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
