// Insomnia Cookies brand module — real API integration.
//
// Frontend: web/src/pages/insomnia/ (Insomnia.svelte + state/adapter/components).
// Upstream contracts (verified live, see insomia-qa/endpoints.md):
//   GraphQL  https://api.insomniacookies.com/graphql
//     SIGNUP_CUSTOMER  -> signupCustomerV2(email, firstName, lastName, code, phone, ...)
//                         returns a PendingCustomer and sends the 4-digit SMS.
//     confirmCustomerSignup(telephoneOtp, id) -> { token }  (the sign-in; the
//                         confirmed customer gets a NEW canonical id via `me`).
//     resendCustomerVerificationTelephoneOtp(id) -> true.
//     UserDetails { me { ... } } with "Authorization: Bearer <token>" -> profile.
//   SMSCode  https://api.smscode.gg/v1  (rent a number when none is provided)
//
// Gotchas baked in: `code` is the dial code ("+1") and `phone` the 10-digit
// national number (sending the full international number as `phone` makes the
// OTP invalid); no verification-token headers (a stale one breaks confirm);
// the OTP is 4 digits; SMSCode orders in OTP_RECEIVED cannot be cancelled.
use ao_core::{ApiError, ApiResult, Ctx};
use axum::{
    extract::{Path, State},
    routing::{delete, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const GRAPHQL: &str = "https://api.insomniacookies.com/graphql";
const SMSCODE: &str = "https://api.smscode.gg/v1";
/// SMSCode country id for the USA (the app's default market, selected-country 1).
const SMSCODE_US_COUNTRY_ID: &str = "188";

const SIGNUP_QUERY: &str = "mutation SIGNUP_CUSTOMER($email: String!, $firstName: String!, $lastName: String!, $code: String!, $phone: String!, $gRepcaptchaResponse: String, $newsletter: Boolean!, $subscriptionIds: [Int!], $inviteCode: String) { signupCustomerV2( email: $email firstName: $firstName lastName: $lastName code: $code phone: $phone gRepcaptchaResponse: $gRepcaptchaResponse newsletter: $newsletter subscriptionIds: $subscriptionIds inviteCode: $inviteCode ) { __typename customer { __typename id firstname lastname phone email } } }";
const CONFIRM_QUERY: &str = "mutation confirmCustomerSignup($telephoneOtp: String!, $id: String, $orderCode: String) { confirmCustomerSignup(telephoneOtp: $telephoneOtp, id: $id, orderCode: $orderCode) { __typename token } }";
const RESEND_QUERY: &str = "mutation resendCustomerVerificationTelephoneOtp($code: String, $phone: String, $email: String, $password: String, $id: String) { resendCustomerVerificationTelephoneOtp( code: $code phone: $phone email: $email password: $password id: $id ) }";
const USER_QUERY: &str = "query UserDetails { me { __typename id firstname lastname email telephone prefixTelephone phoneTelephone loyalty { __typename id points rewards } } }";

static WRITING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Default, Serialize, Deserialize, PartialEq, Clone)]
#[serde(rename_all = "snake_case")]
enum Status {
    #[default]
    Pending,
    Verified,
    SignedIn,
}

#[derive(Default, Serialize, Deserialize, Clone)]
struct InsomniaAccount {
    /// Local id (uuid) — the frontend's stable identifier.
    id: String,
    email: String,
    first_name: String,
    last_name: String,
    /// Full international number for display, e.g. "+15551234567".
    phone: String,
    /// Dial code sent as signupCustomerV2 `code`, e.g. "+1".
    #[serde(default = "default_dial")]
    dial_code: String,
    /// National number sent as signupCustomerV2 `phone`, e.g. "5551234567".
    #[serde(default)]
    national: String,
    newsletter: bool,
    status: Status,
    /// PendingCustomer id returned by signupCustomerV2.
    #[serde(default)]
    pending_id: String,
    /// Canonical customer id after confirmation (me.id — differs from pending_id).
    #[serde(default)]
    customer_id: String,
    /// Session token from confirmCustomerSignup (the sign-in).
    #[serde(default)]
    token: String,
    /// Stable per-account device UUID (identifierForVendor stand-in for headers).
    #[serde(default)]
    device_token: String,
    /// SMSCode order id when we rented the number (0 = user-provided).
    #[serde(default)]
    smscode_order_id: u64,
    created_at: String,
}

fn default_dial() -> String {
    "+1".into()
}

impl InsomniaAccount {
    fn profile(&self) -> Value {
        json!({
            "id": self.id, "first_name": self.first_name, "last_name": self.last_name,
            "email": self.email, "phone": self.phone, "newsletter": self.newsletter,
            "status": self.status, "token": self.token, "created_at": self.created_at,
            "pending_id": self.pending_id, "customer_id": self.customer_id,
            "dial_code": self.dial_code, "national": self.national,
            "smscode_order_id": self.smscode_order_id,
        })
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct InsomniaConfig {
    accounts: Vec<InsomniaAccount>,
    deleted_accounts: Vec<InsomniaAccount>,
    /// Optional SMSCode token override (falls back to the environment or private agent file).
    smscode_token: String,
}

impl InsomniaConfig {
    fn index(&self, id: &str) -> ApiResult<usize> {
        self.accounts
            .iter()
            .position(|a| a.id == id || a.email.eq_ignore_ascii_case(id))
            .ok_or_else(|| ApiError::NotFound("Insomnia account not found".into()))
    }

    fn pending(&self, id: &str) -> ApiResult<usize> {
        let i = self.index(id)?;
        if self.accounts[i].status != Status::Pending {
            return Err(ApiError::bad("Account already verified"));
        }
        Ok(i)
    }

    fn save(&self, ctx: &Ctx) -> ApiResult<()> {
        ctx.save_module_config("insomnia", self)
            .map_err(ApiError::internal)
    }
}

fn smscode_token(ctx: &Ctx, cfg: &InsomniaConfig) -> String {
    if !cfg.smscode_token.trim().is_empty() {
        return cfg.smscode_token.clone();
    }
    std::env::var("SMSCODE_API_TOKEN")
        .or_else(|_| std::fs::read_to_string(ctx.paths().data.join("insomnia/smscode-token")))
        .unwrap_or_default()
        .trim()
        .to_owned()
}

/// Split a raw phone into (dial_code, national). US-centric like the app;
/// an 11-digit number starting with 1 or a bare 10-digit number is +1.
fn split_phone(raw: &str) -> (String, String) {
    let digits: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() == 11 && digits.starts_with('1') {
        ("+1".into(), digits[1..].to_string())
    } else {
        ("+1".into(), digits)
    }
}

/// POST a GraphQL operation with the app's headers; returns `data` or errors.
#[allow(clippy::too_many_arguments)]
async fn graphql(
    ctx: &Ctx,
    operation: &str,
    query: &str,
    variables: Value,
    token: Option<&str>,
    device_token: &str,
    customer_id: Option<&str>,
) -> ApiResult<Value> {
    let op_type = if query.trim_start().starts_with("mutation") {
        "mutation"
    } else {
        "query"
    };
    let mut headers: Vec<(String, String)> = vec![
        (
            "user-agent".into(),
            "Insomnia/20261211.3 CFNetwork/3896.200.61 Darwin/27.2.0".into(),
        ),
        ("content-type".into(), "application/json".into()),
        (
            "accept".into(),
            "multipart/mixed;deferSpec=20220824,application/graphql-response+json,application/json"
                .into(),
        ),
        ("accept-language".into(), "en-US,en;q=0.9".into()),
        ("origin".into(), "https://insomniacookies.com".into()),
        ("x-apollo-operation-name".into(), operation.to_string()),
        ("x-graphql-operation".into(), operation.to_string()),
        ("x-apollo-operation-type".into(), op_type.to_string()),
        (
            "apollographql-client-name".into(),
            "com.insomniacookies.insomnia-apollo-ios".into(),
        ),
        (
            "apollographql-client-version".into(),
            "10.0.3+20261211.3".into(),
        ),
        ("consumer-platform".into(), "iOS".into()),
        ("app-version".into(), "10.0.3".into()),
        ("selected-country".into(), "1".into()),
        ("device-token".into(), device_token.to_string()),
        (
            "marketing-user-id".into(),
            customer_id.unwrap_or(device_token).to_string(),
        ),
        ("autocomplete-token".into(), String::new()),
        ("order-code".into(), String::new()),
    ];
    if let Some(t) = token {
        headers.push(("authorization".into(), format!("Bearer {t}")));
    }
    let body = json!({
        "extensions": {"clientLibrary": {"name": "apollo-ios", "version": "1.25.2"}},
        "operationName": operation,
        "query": query,
        "variables": variables,
    });
    let mut req = ctx.http().post(GRAPHQL);
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let res = req.json(&body).send().await.map_err(ApiError::from)?;
    let status = res.status();
    let text = res.text().await.map_err(ApiError::from)?;
    let v: Value = serde_json::from_str(&text).map_err(|_| {
        ApiError::internal(format!(
            "Insomnia GraphQL HTTP {status}: {}",
            text.chars().take(200).collect::<String>()
        ))
    })?;
    if let Some(errs) = v.get("errors").and_then(Value::as_array) {
        if !errs.is_empty() {
            let msgs: Vec<String> = errs
                .iter()
                .filter_map(|e| e.get("message").and_then(Value::as_str).map(String::from))
                .collect();
            return Err(ApiError::bad(format!("Insomnia: {}", msgs.join("; "))));
        }
    }
    v.get("data")
        .cloned()
        .ok_or_else(|| ApiError::internal("Insomnia: no data in response"))
}

/// Rent a number from SMSCode (cheapest active US product). Returns (order_id, phone).
async fn rent_number(ctx: &Ctx, token: &str) -> ApiResult<(u64, String)> {
    if token.is_empty() {
        return Err(ApiError::bad(
            "Provide a phone number or configure SMSCODE_API_TOKEN on this computer.",
        ));
    }
    let res = ctx
        .http()
        .get(format!("{SMSCODE}/catalog/products"))
        .bearer_auth(token)
        .query(&[
            ("country_id", SMSCODE_US_COUNTRY_ID),
            ("sort", "price_asc"),
            ("limit", "100"),
        ])
        .send()
        .await
        .map_err(ApiError::from)?;
    let v: Value = res.json().await.map_err(ApiError::from)?;
    let products = v
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let product_id = products
        .iter()
        .filter(|p| p.get("active").and_then(Value::as_bool).unwrap_or(true))
        .min_by_key(|p| p.get("price").and_then(Value::as_u64).unwrap_or(u64::MAX))
        .and_then(|p| p.get("id").and_then(Value::as_u64))
        .ok_or_else(|| ApiError::internal("SMSCode: no active US products"))?;
    let res = ctx
        .http()
        .post(format!("{SMSCODE}/orders/create"))
        .bearer_auth(token)
        .header("Idempotency-Key", uuid::Uuid::new_v4().to_string())
        .json(&json!({"product_id": product_id, "quantity": 1}))
        .send()
        .await
        .map_err(ApiError::from)?;
    let v: Value = res.json().await.map_err(ApiError::from)?;
    // v1 envelope: {"success":true,"data":{"orders":[{...}],"failed_count":0}}
    let data = v.get("data").cloned().unwrap_or(Value::Null);
    let order = data
        .get("orders")
        .and_then(Value::as_array)
        .and_then(|o| o.first().cloned())
        .unwrap_or(data);
    let id = order
        .get("id")
        .and_then(Value::as_u64)
        .ok_or_else(|| ApiError::internal(format!("SMSCode order id missing: {v}")))?;
    let phone = order
        .get("phone_number")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if phone.is_empty() {
        return Err(ApiError::internal("SMSCode order has no phone_number"));
    }
    Ok((id, phone))
}

/// Poll a rented SMSCode order for its 4-digit OTP (null until the SMS lands).
async fn smscode_otp(ctx: &Ctx, token: &str, order_id: u64) -> ApiResult<Option<String>> {
    let res = ctx
        .http()
        .get(format!("{SMSCODE}/orders/{order_id}"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(ApiError::from)?;
    let v: Value = res.json().await.map_err(ApiError::from)?;
    let d = v.get("data").cloned().unwrap_or(Value::Null);
    Ok(d.get("otp_code")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from))
}

/// Release a rented SMSCode number once signup is confirmed.
async fn finish_smscode_order(ctx: &Ctx, token: &str, order_id: u64) {
    if order_id == 0 {
        return;
    }
    let _ = ctx
        .http()
        .post(format!("{SMSCODE}/orders/finish"))
        .bearer_auth(token)
        .json(&json!({"id": order_id}))
        .send()
        .await;
}

#[derive(Deserialize)]
struct Signup {
    first_name: String,
    last_name: String,
    #[serde(default)]
    email: Option<String>,
    /// National number; when absent (and auto_rent) a number is rented via SMSCode.
    #[serde(default)]
    phone: Option<String>,
    #[serde(default = "default_dial")]
    country_code: String,
    #[serde(default)]
    newsletter: bool,
    #[serde(default)]
    auto_rent: Option<bool>,
}

#[derive(Deserialize)]
struct AccountId {
    #[serde(alias = "accountId", alias = "account_id")]
    account_id: String,
}

#[derive(Deserialize)]
struct Confirm {
    #[serde(flatten)]
    account: AccountId,
    code: String,
}

async fn status(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let cfg: InsomniaConfig = ctx.module_config("insomnia");
    Ok(Json(json!({
        "accounts": cfg.accounts.iter().map(InsomniaAccount::profile).collect::<Vec<_>>(),
        "total_created": cfg.accounts.len() + cfg.deleted_accounts.len(),
    })))
}

async fn signup(State(ctx): State<Ctx>, Json(input): Json<Signup>) -> ApiResult<Json<Value>> {
    if input.first_name.trim().is_empty() || input.last_name.trim().is_empty() {
        return Err(ApiError::bad("First and last name are required"));
    }
    let _guard = WRITING
        .try_lock()
        .map_err(|_| ApiError::Conflict("An Insomnia account update is in progress".into()))?;
    let mut cfg: InsomniaConfig = ctx.module_config("insomnia");
    let email_in = input
        .email
        .as_deref()
        .map(str::trim)
        .filter(|e| !e.is_empty());
    if let Some(e) = email_in {
        if cfg.accounts.iter().any(|a| a.email.eq_ignore_ascii_case(e)) {
            return Err(ApiError::bad("Account already saved"));
        }
    }

    // Phone: user-provided, or rented from SMSCode when absent.
    let phone_in = input
        .phone
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty());
    let (dial_code, national, order_id) = match phone_in {
        Some(p) => {
            let digits: String = p.chars().filter(|c| c.is_ascii_digit()).collect();
            let dial = input.country_code.trim();
            let dial = if dial.is_empty() { "+1" } else { dial };
            (dial.to_string(), digits, 0u64)
        }
        None if input.auto_rent.unwrap_or(true) => {
            let (oid, number) = rent_number(&ctx, &smscode_token(&ctx, &cfg)).await?;
            let (d, n) = split_phone(&number);
            (d, n, oid)
        }
        None => {
            return Err(ApiError::bad("Provide a phone number or enable auto_rent"));
        }
    };
    let email = email_in.map(String::from).unwrap_or_else(|| {
        format!(
            "qa_test_{}@example.com",
            &uuid::Uuid::new_v4().simple().to_string()[..8]
        )
    });
    let device_token = uuid::Uuid::new_v4().to_string().to_uppercase();

    let data = graphql(
        &ctx,
        "SIGNUP_CUSTOMER",
        SIGNUP_QUERY,
        json!({
            "code": dial_code,
            "email": email,
            "firstName": input.first_name.trim(),
            "lastName": input.last_name.trim(),
            "phone": national,
            "gRepcaptchaResponse": null,
            "newsletter": input.newsletter,
            "subscriptionIds": [11, 1],
            "inviteCode": null,
        }),
        None,
        &device_token,
        None,
    )
    .await?;
    let customer = data
        .get("signupCustomerV2")
        .and_then(|s| s.get("customer"))
        .cloned()
        .ok_or_else(|| ApiError::internal("Insomnia signup: no customer in response"))?;
    let pending_id = customer
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let real_email = customer
        .get("email")
        .and_then(Value::as_str)
        .unwrap_or(&email)
        .to_string();

    let account = InsomniaAccount {
        id: uuid::Uuid::new_v4().to_string(),
        email: real_email,
        first_name: input.first_name.trim().to_string(),
        last_name: input.last_name.trim().to_string(),
        phone: format!("{dial_code}{national}"),
        dial_code,
        national,
        newsletter: input.newsletter,
        status: Status::Pending,
        pending_id,
        customer_id: String::new(),
        token: String::new(),
        device_token,
        smscode_order_id: order_id,
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    let profile = account.profile();
    cfg.accounts.push(account);
    cfg.save(&ctx)?;
    Ok(Json(
        json!({"account": profile, "total_created": cfg.accounts.len()}),
    ))
}

async fn confirm(State(ctx): State<Ctx>, Json(input): Json<Confirm>) -> ApiResult<Json<Value>> {
    if input.code.len() != 4 || !input.code.bytes().all(|b| b.is_ascii_digit()) {
        return Err(ApiError::bad("Enter four digits"));
    }
    let _guard = WRITING.lock().await;
    let mut cfg: InsomniaConfig = ctx.module_config("insomnia");
    let i = cfg.pending(&input.account.account_id)?;
    let pending_id = cfg.accounts[i].pending_id.clone();
    let device_token = cfg.accounts[i].device_token.clone();
    let order_id = cfg.accounts[i].smscode_order_id;

    let data = graphql(
        &ctx,
        "confirmCustomerSignup",
        CONFIRM_QUERY,
        json!({"telephoneOtp": input.code.trim(), "id": pending_id}),
        None,
        &device_token,
        Some(&pending_id),
    )
    .await?;
    let token = data
        .get("confirmCustomerSignup")
        .and_then(|c| c.get("token"))
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::internal("Insomnia confirm: no token in response"))?
        .to_string();

    // Best-effort canonical id from the authenticated `me` query (the confirmed
    // account gets a NEW id; empty string if the fetch fails — token still works).
    let customer_id = match graphql(
        &ctx,
        "UserDetails",
        USER_QUERY,
        Value::Null,
        Some(&token),
        &device_token,
        Some(&pending_id),
    )
    .await
    {
        Ok(me) => me
            .get("me")
            .and_then(|m| m.get("id"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        Err(_) => String::new(),
    };

    // Scoped mutable update so the borrow ends before cfg is reborrowed below.
    {
        let account = &mut cfg.accounts[i];
        account.token = token.clone();
        account.status = Status::SignedIn;
        account.customer_id = customer_id.clone();
    }
    let out = cfg.accounts[i].profile();
    cfg.save(&ctx)?;
    // Release the rented number now that signup is confirmed.
    finish_smscode_order(&ctx, &smscode_token(&ctx, &cfg), order_id).await;
    Ok(Json(
        json!({"token": token, "customerId": customer_id, "account": out}),
    ))
}

async fn resend(State(ctx): State<Ctx>, Json(input): Json<AccountId>) -> ApiResult<Json<Value>> {
    let cfg: InsomniaConfig = ctx.module_config("insomnia");
    let i = cfg.pending(&input.account_id)?;
    let account = &cfg.accounts[i];
    let data = graphql(
        &ctx,
        "resendCustomerVerificationTelephoneOtp",
        RESEND_QUERY,
        json!({"code": null, "phone": null, "email": null, "password": null, "id": account.pending_id}),
        None,
        &account.device_token,
        Some(&account.pending_id),
    )
    .await?;
    Ok(Json(json!({
        "ok": true,
        "resent": data.get("resendCustomerVerificationTelephoneOtp").and_then(Value::as_bool).unwrap_or(false),
    })))
}

async fn signout(State(ctx): State<Ctx>, Json(input): Json<AccountId>) -> ApiResult<Json<Value>> {
    let _guard = WRITING.lock().await;
    let mut cfg: InsomniaConfig = ctx.module_config("insomnia");
    let i = cfg.index(&input.account_id)?;
    // Keep the token so the account can sign back in; mark it verified.
    cfg.accounts[i].status = Status::Verified;
    let profile = cfg.accounts[i].profile();
    cfg.save(&ctx)?;
    Ok(Json(json!({"ok": true, "account": profile})))
}

async fn user(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let cfg: InsomniaConfig = ctx.module_config("insomnia");
    let account = &cfg.accounts[cfg.index(&id)?];
    if account.token.is_empty() {
        return Err(ApiError::bad("Sign in first"));
    }
    let me = graphql(
        &ctx,
        "UserDetails",
        USER_QUERY,
        Value::Null,
        Some(&account.token),
        &account.device_token,
        Some(&account.customer_id),
    )
    .await?;
    let me = me.get("me").cloned().unwrap_or(Value::Null);
    // Map onto the frontend Profile shape, keeping the local id stable.
    let phone = match (
        me.get("prefixTelephone").and_then(Value::as_str),
        me.get("phoneTelephone").and_then(Value::as_str),
    ) {
        (Some(pre), Some(nat)) => format!("{pre}{nat}"),
        _ => account.phone.clone(),
    };
    Ok(Json(json!({
        "id": account.id,
        "first_name": me.get("firstname").and_then(Value::as_str).unwrap_or(&account.first_name),
        "last_name": me.get("lastname").and_then(Value::as_str).unwrap_or(&account.last_name),
        "email": me.get("email").and_then(Value::as_str).unwrap_or(&account.email),
        "phone": phone,
        "newsletter": account.newsletter,
        "loyalty": me.get("loyalty").cloned().unwrap_or(Value::Null),
    })))
}

/// Poll a rented SMSCode number for its 4-digit code (UI auto-fill helper).
async fn otp(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let cfg: InsomniaConfig = ctx.module_config("insomnia");
    let account = &cfg.accounts[cfg.index(&id)?];
    if account.smscode_order_id == 0 {
        return Ok(Json(json!({"code": null, "rented": false})));
    }
    let code = smscode_otp(&ctx, &smscode_token(&ctx, &cfg), account.smscode_order_id).await?;
    Ok(Json(json!({
        "code": code,
        "rented": true,
        "order_id": account.smscode_order_id,
    })))
}

async fn delete_account(State(ctx): State<Ctx>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let _guard = WRITING.lock().await;
    let mut cfg: InsomniaConfig = ctx.module_config("insomnia");
    let i = cfg.index(&id)?;
    let removed = cfg.accounts.remove(i);
    cfg.deleted_accounts.push(removed);
    cfg.save(&ctx)?;
    Ok(Json(
        json!({"ok": true, "id": id, "backup_count": cfg.deleted_accounts.len()}),
    ))
}

pub fn router() -> Router<Ctx> {
    Router::new()
        .route("/insomnia", get(status))
        .route("/insomnia/signup", post(signup))
        .route("/insomnia/confirm", post(confirm))
        .route("/insomnia/resend", post(resend))
        .route("/insomnia/signout", post(signout))
        .route("/insomnia/user/{id}", get(user))
        .route("/insomnia/otp/{id}", get(otp))
        .route("/insomnia/accounts/{id}", delete(delete_account))
}
