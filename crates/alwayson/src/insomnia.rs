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
    extract::{Path, Query, State},
    routing::{delete, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const GRAPHQL: &str = "https://api.insomniacookies.com/graphql";
const SMSCODE: &str = "https://api.smscode.gg/v1";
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
    #[serde(flatten)]
    mailbox: crate::mail::Mailbox,
    #[serde(default)]
    birthday: String,
    #[serde(default)]
    birthday_synced: bool,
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
            "has_inbox":self.mailbox.configured(),
            "birthday":self.birthday, "birthday_synced": self.birthday_synced,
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

    fn replacement_index(&self, id: &str) -> ApiResult<usize> {
        let i = self.pending(id)?;
        if id.is_empty() || self.accounts[i].id != id {
            return Err(ApiError::bad("Select a pending signup by ID."));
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

async fn sms_data(request: reqwest::RequestBuilder) -> ApiResult<Value> {
    let response = request
        .timeout(std::time::Duration::from_secs(12))
        .send()
        .await?;
    let status = response.status();
    let body: Value = response.json().await?;
    if !status.is_success() || body["success"] == false || body["data"].is_null() {
        return Err(ApiError::bad(format!(
            "SMSCode request failed ({status}). Check the token, balance and order status."
        )));
    }
    Ok(body["data"].clone())
}

fn cheapest_product(products: &Value) -> ApiResult<u64> {
    products
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            if p["active"] == false {
                return None;
            }
            let price = p["price"]
                .as_f64()
                .or_else(|| p["price"].as_str()?.parse().ok())?;
            if !price.is_finite() || price < 0.0 {
                return None;
            }
            Some((price, p["id"].as_u64()?))
        })
        .min_by(|x, y| x.0.total_cmp(&y.0))
        .map(|x| x.1)
        .ok_or_else(|| ApiError::bad("SMSCode has no active US products."))
}

async fn rent_number(ctx: &Ctx, token: &str) -> ApiResult<(u64, String)> {
    let countries = sms_data(
        ctx.http()
            .get(format!("{SMSCODE}/catalog/countries"))
            .bearer_auth(token),
    )
    .await?;
    let us = countries
        .as_array()
        .into_iter()
        .flatten()
        .find(|c| {
            c["code"]
                .as_str()
                .is_some_and(|s| s.eq_ignore_ascii_case("US"))
        })
        .and_then(|c| c["id"].as_u64())
        .ok_or_else(|| ApiError::bad("SMSCode US country unavailable."))?;
    let products = sms_data(
        ctx.http()
            .get(format!("{SMSCODE}/catalog/products"))
            .bearer_auth(token)
            .query(&[
                ("country_id", us.to_string()),
                ("sort", "price_asc".into()),
                ("limit", "100".into()),
            ]),
    )
    .await?;
    let product_id = cheapest_product(&products)?;
    let data = sms_data(
        ctx.http()
            .post(format!("{SMSCODE}/orders/create"))
            .bearer_auth(token)
            .header("Idempotency-Key", uuid::Uuid::new_v4().to_string())
            .json(&json!({"product_id":product_id,"quantity":1})),
    )
    .await?;
    let order = data
        .get("orders")
        .and_then(Value::as_array)
        .and_then(|o| o.first().cloned())
        .unwrap_or(data);
    let id = order
        .get("id")
        .and_then(Value::as_u64)
        .ok_or_else(|| ApiError::internal("SMSCode order id missing"))?;
    let phone = order
        .get("phone_number")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if split_phone(&phone).1.len() != 10 {
        close_order(ctx, id, "cancel").await;
        return Err(ApiError::internal("SMSCode returned an invalid US number."));
    }
    Ok((id, phone))
}

/// Poll a rented SMSCode order for its 4-digit OTP (null until the SMS lands).
async fn smscode_otp(ctx: &Ctx, token: &str, order_id: u64) -> ApiResult<Option<String>> {
    let order = sms_data(
        ctx.http()
            .get(format!("{SMSCODE}/orders/{order_id}"))
            .bearer_auth(token),
    )
    .await?;
    if !matches!(order["status"].as_str(), Some("ACTIVE" | "OTP_RECEIVED")) {
        return Err(ApiError::bad("This SMSCode order has closed."));
    }
    Ok(order["otp_code"]
        .as_str()
        .filter(|s| s.len() == 4 && s.bytes().all(|c| c.is_ascii_digit()))
        .map(str::to_owned))
}

/// Release a rented SMSCode number once signup is confirmed.
async fn close_order(ctx: &Ctx, order_id: u64, action: &str) {
    if order_id == 0 {
        return;
    }
    let _ = ctx
        .http()
        .post(format!("{SMSCODE}/orders/{action}"))
        .timeout(std::time::Duration::from_secs(5))
        .bearer_auth(smscode_token(ctx, &ctx.module_config("insomnia")))
        .json(&json!({"id": order_id}))
        .send()
        .await;
}

#[derive(Deserialize)]
struct Signup {
    #[serde(default)]
    replace_pending_id: Option<String>,
    #[serde(default)]
    birthday: Option<String>,
    first_name: String,
    last_name: String,
    #[serde(default)]
    email: Option<String>,
    /// Provision this managed address instead of using a personal email.
    inbox_address: Option<String>,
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

fn suggested_email(defaults: &crate::account_defaults::AccountDefaults) -> String {
    let number = 1000 + uuid::Uuid::new_v4().as_u128() % 9000;
    format!("{}1{number}@{}", defaults.prefix(), crate::mail::DEFAULT_DOMAIN)
}

async fn status(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let defaults = crate::account_defaults::AccountDefaults::load(&ctx);
    let cfg: InsomniaConfig = ctx.module_config("insomnia");
    Ok(Json(json!({
        "defaults": defaults,
        "suggested_email": crate::mail::suggestion(&ctx, || suggested_email(&defaults)),
        "accounts": cfg.accounts.iter().map(InsomniaAccount::profile).collect::<Vec<_>>(),
        "total_created": cfg.accounts.len() + cfg.deleted_accounts.len(),
    })))
}

async fn signup(State(ctx): State<Ctx>, Json(input): Json<Signup>) -> ApiResult<Json<Value>> {
    let defaults = crate::account_defaults::AccountDefaults::load(&ctx);
    if input.first_name.trim().is_empty() || input.last_name.trim().is_empty() {
        return Err(ApiError::bad("First and last name are required"));
    }
    let _guard = WRITING
        .try_lock()
        .map_err(|_| ApiError::Conflict("An Insomnia account update is in progress".into()))?;
    let mut cfg: InsomniaConfig = ctx.module_config("insomnia");
    // Hold WRITING through the single config save. A stale request must fail
    // before provisioning an inbox or buying a number.
    let replacement = input.replace_pending_id.as_deref()
        .map(|id| cfg.replacement_index(id)).transpose()?;
    let email_in = input
        .email
        .as_deref()
        .map(str::trim)
        .filter(|e| !e.is_empty());
    if replacement.is_some() && email_in.is_some() {
        return Err(ApiError::bad("A replacement requires a new inbox."));
    }
    if let Some(e) = email_in {
        if cfg.accounts.iter().any(|a| a.email.eq_ignore_ascii_case(e)) {
            return Err(ApiError::bad("Account already saved"));
        }
    }

    let birthday = match input.birthday.as_deref().filter(|v| !v.is_empty()) {
        Some(day) => parse_birthday(day)?,
        None => defaults.insomnia_birthday().to_string(),
    };
    let phone_in = input
        .phone
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty());
    if phone_in.is_none() && input.auto_rent != Some(true) {
        return Err(ApiError::bad("Enter a phone number or select SMSCode."));
    }
    if phone_in.is_none() && smscode_token(&ctx, &cfg).is_empty() {
        return Err(ApiError::bad(
            "Enter a phone number or configure SMSCODE_API_TOKEN on this computer.",
        ));
    }
    let dial = input.country_code.trim();
    let dial = if dial.is_empty() { "+1" } else { dial };
    if let (Some(i), Some(number)) = (replacement, phone_in) {
        let digits: String = number.chars().filter(char::is_ascii_digit).collect();
        if cfg.accounts[i].phone == format!("{dial}{digits}") {
            return Err(ApiError::bad("Enter a different phone number."));
        }
    }
    let (email, mailbox) = match email_in {
        Some(e) => (e.to_owned(), Default::default()),
        None => {
            let address = input.inbox_address.or_else(|| crate::mail::suggestion(&ctx, || suggested_email(&defaults)));
            crate::mail::create(&ctx, address.as_deref()).await?
        }
    };

    // Phone: user-provided, or rented from SMSCode when absent.
    let (dial_code, national, order_id) = match phone_in {
        Some(p) => {
            let digits: String = p.chars().filter(|c| c.is_ascii_digit()).collect();
            (dial.to_string(), digits, 0u64)
        }
        None => {
            let (oid, number) = rent_number(&ctx, &smscode_token(&ctx, &cfg)).await?;
            let (d, n) = split_phone(&number);
            (d, n, oid)
        }
    };
    if let Some(i) = replacement {
        let old = &cfg.accounts[i];
        if old.phone == format!("{dial_code}{national}") || old.email.eq_ignore_ascii_case(&email) {
            if order_id != old.smscode_order_id {
                close_order(&ctx, order_id, "cancel").await;
            }
            return Err(ApiError::bad("The provider returned the same contact details. The old signup is unchanged."));
        }
    }
    let device_token = uuid::Uuid::new_v4().to_string().to_uppercase();

    let signup_result = async {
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
        if pending_id.is_empty() {
            return Err(ApiError::internal(
                "Insomnia did not return a pending account ID.",
            ));
        }
        Ok(pending_id)
    }
    .await;
    let pending_id = match signup_result {
        Ok(id) => id,
        Err(e) => {
            close_order(&ctx, order_id, "cancel").await;
            return Err(e);
        }
    };
    let account = InsomniaAccount {
        id: uuid::Uuid::new_v4().to_string(),
        email,
        birthday,
        birthday_synced: false,
        mailbox,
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
    let previous_order = replacement.map(|i| cfg.accounts.remove(i).smscode_order_id);
    cfg.accounts.push(account);
    if let Err(e) = cfg.save(&ctx) {
        close_order(&ctx, order_id, "cancel").await;
        return Err(e);
    }
    if let Some(old) = previous_order.filter(|id| *id != order_id) {
        close_order(&ctx, old, "cancel").await;
    }
    Ok(Json(
        json!({"account": profile, "suggested_email": crate::mail::suggestion(&ctx, || suggested_email(&defaults)), "total_created": cfg.accounts.len()}),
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
    cfg.save(&ctx)?;
    // Release the rented number now that signup is confirmed.
    close_order(&ctx, order_id, "finish").await;
    // Auth succeeded independently. Preserve the session if the date is rejected.
    if !cfg.accounts[i].birthday.is_empty() && sync_birthday(&ctx, &cfg.accounts[i]).await.is_ok() {
        cfg.accounts[i].birthday_synced = true;
        cfg.save(&ctx)?;
    }
    let out = cfg.accounts[i].profile();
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
    let account = &cfg.accounts[cfg.pending(&id)?];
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
    let cancel_id = if removed.status == Status::Pending {
        removed.smscode_order_id
    } else {
        0
    };
    cfg.deleted_accounts.push(removed);
    cfg.save(&ctx)?;
    close_order(&ctx, cancel_id, "cancel").await;
    Ok(Json(
        json!({"ok": true, "id": id, "backup_count": cfg.deleted_accounts.len()}),
    ))
}

fn parse_birthday(value: &str) -> ApiResult<String> {
    chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map(|d| d.to_string())
        .map_err(|_| ApiError::bad("Choose a valid birthday."))
}

async fn sync_birthday(ctx: &Ctx, a: &InsomniaAccount) -> ApiResult<()> {
    if a.token.is_empty() {
        return Err(ApiError::bad("Sign in first."));
    }
    let data = graphql(
        ctx,
        "updateCustomerDetails",
        "mutation updateCustomerDetails($firstName: String!, $lastName: String!, $email: String!, $telephone: String!, $birthday: Date, $prefixTelephone: String!, $phoneTelephone: String!) { updateCustomer(input: { firstName: $firstName lastName: $lastName email: $email telephone: $telephone birthday: $birthday prefixTelephone: $prefixTelephone phoneTelephone: $phoneTelephone }) { __typename } }",
        json!({"firstName":a.first_name,"lastName":a.last_name,"email":a.email,"telephone":format!("{} {}",a.dial_code,a.national),"prefixTelephone":a.dial_code,"phoneTelephone":a.national,"birthday":a.birthday}),
        Some(&a.token),
        &a.device_token,
        Some(&a.customer_id),
    ).await?;
    if !data["updateCustomer"].is_object() {
        return Err(ApiError::bad("Insomnia did not save the birthday."));
    }
    Ok(())
}

#[derive(Deserialize)]
struct Birthday {
    birthday: String,
}

async fn update_birthday(
    State(ctx): State<Ctx>,
    Path(id): Path<String>,
    Json(body): Json<Birthday>,
) -> ApiResult<Json<Value>> {
    let _guard = WRITING.lock().await;
    let mut cfg: InsomniaConfig = ctx.module_config("insomnia");
    let i = cfg.index(&id)?;
    let account = &mut cfg.accounts[i];
    account.birthday = parse_birthday(&body.birthday)?;
    account.birthday_synced = false;
    if account.status != Status::Pending {
        sync_birthday(&ctx, account).await?;
        account.birthday_synced = true;
    }
    let out = account.profile();
    cfg.save(&ctx)?;
    Ok(Json(out))
}

async fn inbox(
    State(ctx): State<Ctx>,
    Query(q): Query<crate::inbox::MailQuery>,
) -> ApiResult<Json<Value>> {
    let cfg: InsomniaConfig = ctx.module_config("insomnia");
    let account = cfg
        .accounts
        .iter()
        .find(|a| Some(&a.email) == q.email.as_ref() && a.mailbox.configured())
        .ok_or_else(|| ApiError::NotFound("No saved inbox for this account.".into()))?;
    crate::inbox::inbox(
        &ctx,
        "insomnia",
        &account.email,
        &account.mailbox,
        q.id.as_deref(),
        false,
    )
    .await
}

mod android;

pub fn router() -> Router<Ctx> {
    Router::new()
        .route("/insomnia", get(status))
        .route("/insomnia/inbox", get(inbox))
        .route("/insomnia/birthday/{id}", post(update_birthday))
        .route("/insomnia/open-account", post(android::open_account))
        .route("/insomnia/signup", post(signup))
        .route("/insomnia/confirm", post(confirm))
        .route("/insomnia/resend", post(resend))
        .route("/insomnia/signout", post(signout))
        .route("/insomnia/user/{id}", get(user))
        .route("/insomnia/otp/{id}", get(otp))
        .route("/insomnia/accounts/{id}", delete(delete_account))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn archived_inbox_after_restart() {
        let fixture = crate::test_data::TestData::new();
        let email = "saved@example.test";
        let cfg = InsomniaConfig {
            accounts: vec![InsomniaAccount {
                email: email.into(),
                mailbox: serde_json::from_value(json!({"mailbox_password":"fixture"})).unwrap(),
                birthday: "2028-02-29".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let writer = fixture.open();
        cfg.save(&writer).unwrap();
        crate::inbox::seed_message(&writer, "insomnia", email, "saved", &json!({"text":"Hello"}));
        let ctx = fixture.open();
        let request = |address: &str| Query(crate::inbox::MailQuery {
            email: Some(address.into()),
            id: Some("saved".into()),
        });
        let Json(body) = inbox(State(ctx.clone()), request(email)).await.unwrap();
        assert_eq!(body["text"], "Hello");
        assert!(inbox(State(ctx), request("other@example.test")).await.is_err());
    }

    #[test]
    fn only_replace_a_current_pending_id() {
        let mut cfg = InsomniaConfig::default();
        cfg.accounts.push(InsomniaAccount {
            id: "pending-id".into(),
            email: "old@example.test".into(),
            ..Default::default()
        });
        assert_eq!(cfg.replacement_index("pending-id").unwrap(), 0);
        assert!(cfg.replacement_index("old@example.test").is_err());
        cfg.accounts[0].status = Status::Verified;
        assert!(cfg.replacement_index("pending-id").is_err());
        cfg.accounts[0].status = Status::SignedIn;
        assert!(cfg.replacement_index("pending-id").is_err());
        cfg.accounts.clear();
        assert!(cfg.replacement_index("pending-id").is_err());
    }

    #[test]
    fn generated_address_uses_mail_domain() {
        let email = suggested_email(&Default::default());
        let (name, domain) = email.split_once('@').unwrap();
        assert_eq!(domain, crate::mail::DEFAULT_DOMAIN);
        let digits = name.strip_prefix("TobinP1").unwrap();
        assert_eq!(digits.len(), 4);
        assert!(digits.bytes().all(|c| c.is_ascii_digit()));
    }

    #[test]
    fn signup_fields() {
        assert_eq!(split_phone("+1 (202) 555-0113").1, "2025550113");
        assert_eq!(parse_birthday("2028-02-29").unwrap(), "2028-02-29");
        assert!(parse_birthday("2027-02-29").is_err());
        let row = InsomniaAccount {
            mailbox: serde_json::from_value(json!({"mailbox_password":"private-fixture"})).unwrap(),
            birthday: "2028-02-29".into(),
            ..Default::default()
        };
        let restored: InsomniaAccount =
            serde_json::from_value(serde_json::to_value(row).unwrap()).unwrap();
        assert_eq!(restored.profile()["has_inbox"], true);
        assert!(!restored.profile().to_string().contains("private-fixture"));
        assert_eq!(restored.profile()["birthday"], "2028-02-29");
    }
    #[test]
    fn selects_cheapest_active_product() {
        let items = json!([{"id":1,"price":"0.35"},{"id":2,"price":0.01,"active":false},{"id":3,"price":0.15}]);
        assert_eq!(cheapest_product(&items).unwrap(), 3);
        assert!(cheapest_product(&json!([])).is_err());
    }
}
