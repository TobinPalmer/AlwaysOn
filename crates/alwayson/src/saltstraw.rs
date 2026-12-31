use crate::inbox::MailQuery;
use ao_core::{ApiError, ApiResult, Ctx};
use axum::{
    extract::{Query, State},
    routing::{delete, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

mod sign_in;

const API: &str = "https://api.thanx.com";
const DUCKMAIL: &str = "https://api.duckmail.sbs";
const CLIENT_ID: &str = "5f5e3f062fe08303328ea044cf2144137090030ce77dd6ef319dd3ea9baa1e3d";
const LOCATION_ID: &str = "qeyj4rqc57qxk8d";
const ORDER_LOCATION_ID: &str = "12659";
const MENU_URL: &str = "https://order.thanx.com/saltandstraw?location=12659";
const DEFAULT_DOMAIN: &str = "niceground.shop";
static WRITING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Serialize, Deserialize, Default)]
struct SaltStrawAccount {
    email: String,
    #[serde(default)]
    password: String,
    access_token: String,
    mailbox_token: String,
    #[serde(default)]
    pickup_cart: String,
    #[serde(default)]
    device: String,
    #[serde(default)]
    device_reset_ms: i64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    opened_sign_in: String,
    #[serde(default)]
    sign_in_since_ms: i64,
    first_name: String,
    last_name: String,
    created_at: String,
}
#[derive(Clone, Serialize, Deserialize, Default)]
struct SaltStrawConfig {
    #[serde(default)]
    accounts: Vec<SaltStrawAccount>,
    #[serde(default)]
    deleted_accounts: Vec<SaltStrawAccount>,
    #[serde(default = "default_next")]
    next_number: u64,
    #[serde(default = "default_domain")]
    domain: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    access_token: String,
    #[serde(default)]
    first_name: String,
    #[serde(default)]
    last_name: String,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    last_order_submitted_at: String,
}
fn default_next() -> u64 {
    3
}
fn default_domain() -> String {
    DEFAULT_DOMAIN.into()
}
#[derive(Deserialize)]
struct SignupRequest {
    first_name: String,
    last_name: String,
    email: Option<String>,
    device: String,
    device_reset_ms: i64,
}
fn config(mut c: SaltStrawConfig) -> SaltStrawConfig {
    if c.accounts.is_empty() && !c.email.is_empty() {
        c.accounts.push(SaltStrawAccount {
            email: std::mem::take(&mut c.email),
            password: std::mem::take(&mut c.password),
            access_token: std::mem::take(&mut c.access_token),
            mailbox_token: String::new(),

            first_name: std::mem::take(&mut c.first_name),
            last_name: std::mem::take(&mut c.last_name),
            created_at: std::mem::take(&mut c.created_at),
            ..Default::default()
        });
        c.next_number = c.next_number.max(4);
    }
    if c.domain.trim().is_empty() {
        c.domain = DEFAULT_DOMAIN.into();
    }
    c.next_number = c.next_number.max(3);
    c
}
fn public_account(a: &SaltStrawAccount) -> Value {
    json!({"cart_linked":!a.pickup_cart.is_empty(),"email":a.email,"device":a.device,"device_reset_ms":a.device_reset_ms,"first_name":a.first_name,"last_name":a.last_name,"created_at":a.created_at})
}
fn api(
    ctx: &Ctx,
    method: reqwest::Method,
    path: &str,
    token: Option<&str>,
) -> reqwest::RequestBuilder {
    let mut r = ctx
        .http()
        .request(method, format!("{API}{path}"))
        .header("X-ClientId", CLIENT_ID)
        .header("Accept-Version", "v4.0")
        .header("Accept", "application/json");
    if let Some(t) = token {
        r = r.bearer_auth(t)
    }
    r
}
async fn value(req: reqwest::RequestBuilder) -> ApiResult<Value> {
    let r = req.send().await.map_err(ApiError::from)?;
    let s = r.status();
    let t = r.text().await.map_err(ApiError::from)?;
    if !s.is_success() {
        return Err(ApiError::bad(format!(
            "Salt & Straw HTTP {s}: {}",
            t.chars().take(300).collect::<String>()
        )));
    }
    serde_json::from_str(&t).map_err(ApiError::from)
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
        r = r.bearer_auth(t)
    }
    if let Some(b) = body {
        r = r.json(&b)
    }
    let x = r.send().await.map_err(ApiError::from)?;
    let s = x.status();
    let t = x.text().await.map_err(ApiError::from)?;
    if !s.is_success() {
        return Err(ApiError::internal(format!("DuckMail HTTP {s}: {t}")));
    }
    serde_json::from_str(&t).map_err(ApiError::from)
}
async fn domains(ctx: &Ctx, p: &str) -> Vec<String> {
    let mut o = vec![p.into()];
    if let Ok(v) = duck::<Value>(ctx, reqwest::Method::GET, "/domains", None, None).await {
        if let Some(xs) = v.get("hydra:member").and_then(Value::as_array) {
            for x in xs {
                if let Some(d) = x.get("domain").and_then(Value::as_str) {
                    if !o.iter().any(|v| v == d) {
                        o.push(d.into())
                    }
                }
            }
        }
    }
    o
}
async fn mailbox(ctx: &Ctx, email: &str) -> ApiResult<String> {
    let p = uuid::Uuid::new_v4().to_string();
    duck::<Value>(
        ctx,
        reqwest::Method::POST,
        "/accounts",
        Some(json!({"address":email,"password":p})),
        None,
    )
    .await?;
    let t: Value = duck(
        ctx,
        reqwest::Method::POST,
        "/token",
        Some(json!({"address":email,"password":p})),
        None,
    )
    .await?;
    Ok(t.get("token")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::internal("DuckMail token missing"))?
        .into())
}
// Account removal is archival. Only a successful OS reset releases a device.
fn in_use(c: &SaltStrawConfig, device: &str, reset_ms: i64) -> bool {
    c.accounts
        .iter()
        .chain(&c.deleted_accounts)
        .any(|a| !a.device.is_empty() && a.device == device && a.device_reset_ms == reset_ms)
}

async fn signup(State(ctx): State<Ctx>, Json(i): Json<SignupRequest>) -> ApiResult<Json<Value>> {
    if i.first_name.trim().is_empty() || i.last_name.trim().is_empty() {
        return Err(ApiError::bad("First and last names are required"));
    }
    let _guard = WRITING
        .try_lock()
        .map_err(|_| ApiError::Conflict("A Salt & Straw account update is in progress".into()))?;
    let mut c = config(ctx.module_config("saltstraw"));
    let (device, _reservation) = ao_extras::android::reserve_for_signup(&ctx, &i.device)?;
    if !device.salt_straw_installed || device.last_reset_ms != i.device_reset_ms {
        return Err(ApiError::Conflict(
            "Device has changed or setup is incomplete. Refresh the device list.".into(),
        ));
    }
    if in_use(&c, &i.device, device.last_reset_ms) {
        return Err(ApiError::Conflict(
            "Finish your order and reset this device before creating another account.".into(),
        ));
    }
    let (email, mailbox_token) = if let Some(e) = i
        .email
        .map(|e| e.trim().to_owned())
        .filter(|e| !e.is_empty())
    {
        let token = mailbox(&ctx, &e).await?;
        (e, token)
    } else {
        let mut found = None;
        'domains: for d in domains(&ctx, &c.domain).await {
            for n in c.next_number..c.next_number.saturating_add(100) {
                let e = format!("salt{n}@{d}");
                if let Ok(token) = mailbox(&ctx, &e).await {
                    found = Some((e, token));
                    c.domain = d;
                    c.next_number = n + 1;
                    break 'domains;
                }
            }
        }
        found.ok_or_else(|| ApiError::bad("Could not create a Salt & Straw inbox"))?
    };
    // Submit once. A failed response may still mean the merchant created an account.
    let body = json!({"user":{"email":email,"first_name":i.first_name.trim(),"last_name":i.last_name.trim(),"birth_date":{"year":2002,"month":1,"day":4}}});
    let out = value(api(&ctx, reqwest::Method::POST, "/users", None).json(&body)).await?;
    let access_token = out
        .pointer("/authorization/access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::internal("Thanx signup returned no access token"))?
        .into();
    let a = SaltStrawAccount {
        email,
        access_token,
        mailbox_token,
        device: i.device,
        device_reset_ms: device.last_reset_ms,
        first_name: i.first_name.trim().into(),
        last_name: i.last_name.trim().into(),
        created_at: chrono::Utc::now().to_rfc3339(),
        ..Default::default()
    };
    c.accounts.push(a.clone());
    ctx.save_module_config("saltstraw", &c)
        .map_err(ApiError::internal)?;
    Ok(Json(
        json!({"account":public_account(&a),"domain":c.domain,"next_number":c.next_number}),
    ))
}

#[derive(Deserialize)]
struct ApkRequest {
    device: String,
    device_reset_ms: i64,
}
async fn open_apk(
    State(ctx): State<Ctx>,
    Json(i): Json<ApkRequest>,
) -> ApiResult<Json<ao_extras::android::Instance>> {
    ao_extras::android::open_salt_straw(ctx, i.device, i.device_reset_ms)
        .await
        .map(Json)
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
        config: &'a mut SaltStrawConfig,
        still_assigned: impl FnOnce(&str, i64) -> bool,
    ) -> ApiResult<&'a mut SaltStrawAccount> {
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
        if !account.device.is_empty() && still_assigned(&account.device, account.device_reset_ms) {
            return Err(ApiError::Conflict(
                "This account is on another phone. Refresh to reopen it there.".into(),
            ));
        }
        // Associate the inbox with this phone for the normal, user-confirmed
        // login. Never transfer an Android login or count another signup.
        account.device.clone_from(&self.device);
        account.device_reset_ms = self.device_reset_ms;
        account.sign_in_since_ms = ao_core::now_ms();
        Ok(account)
    }
}

async fn open_account(
    State(ctx): State<Ctx>,
    Json(req): Json<OpenAccount>,
) -> ApiResult<Json<Value>> {
    // Finish saving a successful launch if the PWA goes to sleep during boot.
    tokio::spawn(async move {
        let _guard = WRITING
            .try_lock()
            .map_err(|_| ApiError::Conflict("Account update in progress.".into()))?;
        let mut saved = config(ctx.module_config("saltstraw"));
        let account = req.select(&mut saved, |id, reset| {
            ao_extras::android::has_device_session(&ctx, id, reset)
        })?;
        let live =
            ao_extras::android::open_salt_straw(ctx.clone(), req.device, req.device_reset_ms)
                .await?;
        let response = json!({"instance": live, "account": public_account(account)});
        ctx.save_module_config("saltstraw", &saved)
            .map_err(ApiError::internal)?;
        Ok(Json(response))
    })
    .await
    .map_err(|_| ApiError::internal("Could not confirm app launch. Refresh Salt & Straw."))?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScreenRequest {
    device: String,
    device_reset_ms: i64,
    email: String,
    action: ScreenAction,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum ScreenAction {
    Navigate,
    FillEmail,
}

impl ScreenRequest {
    fn account<'a>(&self, c: &'a SaltStrawConfig) -> ApiResult<&'a SaltStrawAccount> {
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
                ApiError::Conflict("This device session changed. Refresh Salt & Straw.".into())
            })
    }
}

async fn sign_in_screen(
    State(ctx): State<Ctx>,
    Json(req): Json<ScreenRequest>,
) -> ApiResult<Json<Value>> {
    // Finish removing the temporary helper even if the phone disconnects.
    tokio::spawn(async move {
        let _guard = WRITING
            .try_lock()
            .map_err(|_| ApiError::Conflict("Account update in progress.".into()))?;
        let c = config(ctx.module_config("saltstraw"));
        let account = req.account(&c)?;
        let fill = matches!(req.action, ScreenAction::FillEmail).then_some(account.email.as_str());
        ao_extras::android::salt_screen(&ctx, &account.device, account.device_reset_ms, fill)
            .await
            .map(Json)
    })
    .await
    .map_err(|_| ApiError::internal("The Android shortcut was interrupted."))?
}

async fn delete_account(
    State(ctx): State<Ctx>,
    axum::extract::Path(email): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    let _guard = WRITING.lock().await;
    let mut c = config(ctx.module_config("saltstraw"));
    let i = c
        .accounts
        .iter()
        .position(|a| a.email.eq_ignore_ascii_case(&email))
        .ok_or_else(|| ApiError::NotFound("Salt & Straw account not found".into()))?;
    let removed = c.accounts.remove(i);
    c.deleted_accounts.push(removed);
    ctx.save_module_config("saltstraw", &c)
        .map_err(ApiError::internal)?;
    Ok(Json(
        json!({"ok": true, "email": email, "backup_count": c.deleted_accounts.len()}),
    ))
}

pub(crate) fn counts(ctx: &Ctx) -> crate::stats::Counts {
    let c = config(ctx.module_config("saltstraw"));
    crate::stats::counts(
        c.accounts
            .iter()
            .chain(&c.deleted_accounts)
            .map(|a| a.created_at.as_str()),
    )
}

async fn status(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let c = config(ctx.module_config("saltstraw"));
    // A saved session can be resumed without making a merchant request.
    let archived = c
        .deleted_accounts
        .iter()
        .filter(|a| !a.device.is_empty())
        .map(|a| json!({"device":a.device,"device_reset_ms":a.device_reset_ms}))
        .collect::<Vec<_>>();
    Ok(Json(json!({
        "accounts":c.accounts.iter().map(public_account).collect::<Vec<_>>(),
        "sign_in_screen":ao_extras::android::SALT_SCREEN_AVAILABLE,
        "archived_sessions":archived, "domain":c.domain,"next_number":c.next_number,"menu_url":MENU_URL,
        "location":{"id":LOCATION_ID,"order_id":ORDER_LOCATION_ID,"name":"Abbot Kinney","address":"1357 Abbot Kinney Blvd, Venice, CA 90291"}
    })))
}
fn reward_names(data: &Value) -> Option<Vec<String>> {
    let list = data.as_array().or_else(|| data["rewards"].as_array())?;
    let names: Vec<String> = list
        .iter()
        .filter_map(|reward| {
            ["name", "title", "description"]
                .iter()
                .find_map(|key| {
                    reward[*key]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                })
                .map(|s| s.chars().take(100).collect())
        })
        .collect();
    (list.is_empty() || !names.is_empty()).then_some(names)
}

async fn rewards(State(ctx): State<Ctx>, Query(q): Query<MailQuery>) -> ApiResult<Json<Value>> {
    let c = config(ctx.module_config("saltstraw"));
    let a = c
        .accounts
        .iter()
        .find(|a| Some(&a.email) == q.email.as_ref())
        .ok_or_else(|| ApiError::NotFound("Account not found".into()))?;
    let response = value(
        api(
            &ctx,
            reqwest::Method::GET,
            "/rewards",
            Some(&a.access_token),
        )
        .timeout(std::time::Duration::from_secs(6)),
    )
    .await?;
    Ok(Json(json!({"rewards":reward_names(&response)})))
}

async fn mail(ctx: Ctx, q: MailQuery, latest: bool) -> ApiResult<Json<Value>> {
    let c = config(ctx.module_config("saltstraw"));
    let account = match q.email {
        Some(email) => c.accounts.iter().find(|a| a.email == email),
        None => c.accounts.first(),
    }
    .ok_or_else(|| ApiError::NotFound("Account not found".into()))?;
    let Json(mut data) = crate::inbox::inbox(
        &ctx,
        "saltstraw",
        &account.email,
        &account.mailbox_token,
        q.id.as_deref(),
        latest,
    )
    .await?;
    if !latest && q.id.is_none() {
        if let Some((id, _)) = sign_in::pending(&ctx, account, &data).await {
            data["sign_in_id"] = json!(id);
        }
    }
    Ok(Json(data))
}
async fn inbox(State(ctx): State<Ctx>, Query(q): Query<MailQuery>) -> ApiResult<Json<Value>> {
    mail(ctx, q, false).await
}
async fn latest(State(ctx): State<Ctx>, Query(q): Query<MailQuery>) -> ApiResult<Json<Value>> {
    mail(ctx, q, true).await
}

// Ordering still uses v3.5. The v4 account API returns 404 for menu categories.
fn ordering(
    client: &reqwest::Client,
    method: reqwest::Method,
    path: &str,
) -> reqwest::RequestBuilder {
    client
        .request(method, format!("{API}{path}"))
        .header("X-ClientId", CLIENT_ID)
        .header("Accept-Version", "v3.5")
        .header("Accept", "application/json")
        .timeout(std::time::Duration::from_secs(8))
}

#[derive(Deserialize, Serialize)]
struct Choice {
    id: u64,
    name: String,
    price: f64,
    available_now: bool,
    is_disabled: bool,
    max_quantity: Option<usize>,
}
#[derive(Deserialize, Serialize)]
struct Group {
    id: u64,
    name: String,
    required: bool,
    min_selections: Option<usize>,
    max_selections: Option<usize>,
    options: Vec<Choice>,
}
#[derive(Serialize)]
struct Scoop {
    id: u64,
    name: String,
    price: f64,
    groups: Vec<Group>,
}
async fn scoops(client: &reqwest::Client, only: Option<u64>) -> ApiResult<Vec<Scoop>> {
    use reqwest::Method;
    let data = value(
        ordering(client, Method::GET, "/menu_categories")
            .query(&[("location_id", ORDER_LOCATION_ID), ("handoff", "pickup")]),
    )
    .await?;
    let items = data["categories"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| c["name"] == "Ice Cream Scoops" && c["is_disabled"] != true)
        .flat_map(|c| c["items"].as_array().into_iter().flatten())
        .filter(|i| {
            i["available_now"] == true
                && i["is_disabled"] == false
                && only.is_none_or(|id| i["id"] == id)
        });
    let results = futures::future::join_all(items.map(|i| async move {
        let item: Choice = serde_json::from_value(i.clone())?;
        let data = value(
            ordering(
                client,
                Method::GET,
                &format!("/items/{}/modifiers", item.id),
            )
            .query(&[("location_id", ORDER_LOCATION_ID)]),
        )
        .await?;
        let mut groups: Vec<Group> = serde_json::from_value(data["modifiers"].clone())?;
        for g in &mut groups {
            g.options
                .retain(|o| o.available_now && !o.is_disabled && o.max_quantity != Some(0));
            let min = g.min_selections.unwrap_or(0).max(usize::from(g.required));
            // Thanx uses a required group without explicit limits for radio buttons.
            if g.required && g.max_selections.is_none() {
                g.max_selections = Some(min);
            }
            g.min_selections = Some(min);
        }
        if !groups
            .iter()
            .any(|g| g.name == "Ice Cream Flavors" && !g.options.is_empty())
            || groups
                .iter()
                .any(|g| g.options.is_empty() && g.min_selections != Some(0))
        {
            return Err(ApiError::bad("Scoop options unavailable"));
        }
        Ok(Scoop {
            id: item.id,
            name: item.name,
            price: item.price,
            groups,
        })
    }))
    .await;
    let available: Vec<_> = results.into_iter().filter_map(Result::ok).collect();
    if available.is_empty() {
        return Err(ApiError::bad(
            "No pickup scoops available. Refresh the menu.",
        ));
    }
    Ok(available)
}

async fn menu(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(
        json!({"scoops":scoops(ctx.http(),None).await?,"menu_url":MENU_URL}),
    ))
}

#[derive(Deserialize)]
struct CartRequest {
    email: String,
    cart_id: String,
    item_id: u64,
    options: Vec<u64>,
    price_cents: i64,
}
fn cents(n: f64) -> i64 {
    (n * 100.).round() as i64
}
fn build_item(item: &Scoop, options: &[u64], expected: i64) -> ApiResult<Value> {
    let mut price = cents(item.price);
    let mut modifiers = vec![];
    let mut matched = 0;
    for group in &item.groups {
        let start = matched;
        for option in &group.options {
            let quantity = options.iter().filter(|&&id| id == option.id).count();
            if quantity == 0 {
                continue;
            }
            if quantity > option.max_quantity.unwrap_or(1) {
                return Err(ApiError::bad("Too many of one option"));
            }
            price += cents(option.price) * quantity as i64;
            matched += quantity;
            modifiers.push(json!({"id":group.id,"option_id":option.id,"quantity":quantity}));
        }
        let count = matched - start;
        if count < group.min_selections.unwrap_or(0)
            || group.max_selections.is_some_and(|max| count > max)
        {
            return Err(ApiError::bad(format!("Check {}", group.name)));
        }
    }
    if matched != options.len() || price != expected {
        return Err(ApiError::bad("Menu changed. Refresh before adding."));
    }
    Ok(
        json!({"item":{"id":item.id,"name":item.name,"quantity":1,"notes":"","modifiers":modifiers,"price":price as f64/100.}}),
    )
}

fn pending(o: &Value) -> bool {
    o["merchant_id"] == 1095
        && o["location_id"].to_string() == ORDER_LOCATION_ID
        && o["status"] == "pending"
        && o["handoff"] == "pickup"
}
// Mobile pending carts can be absent from the order history. Store only
// the verified cart reference for this account, never a phone session.
fn remember_cart(ctx: &Ctx, email: &str, id: &str) -> ApiResult<()> {
    let mut saved = config(ctx.module_config("saltstraw"));
    let account = saved
        .accounts
        .iter_mut()
        .find(|a| a.email == email)
        .ok_or_else(|| ApiError::bad("Account removed"))?;
    account.pickup_cart = id.to_owned();
    ctx.save_module_config("saltstraw", &saved)
        .map_err(ApiError::internal)
}

fn item_count(order: &Value, item: u64) -> u64 {
    order["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|i| i["item_id"] == item)
        .filter_map(|i| i["quantity"].as_u64())
        .sum()
}

fn cart_reference<'a>(explicit: &'a str, account: &'a SaltStrawAccount) -> &'a str {
    if explicit.trim().is_empty() {
        &account.pickup_cart
    } else {
        explicit.trim()
    }
}

async fn add_item(
    State(ctx): State<Ctx>,
    axum::Extension(caller): axum::Extension<crate::auth::AuthedDevice>,
    Json(input): Json<CartRequest>,
) -> ApiResult<Json<Value>> {
    use reqwest::Method;
    let config = config(ctx.module_config("saltstraw"));
    let account = config
        .accounts
        .iter()
        .find(|a| a.email == input.email)
        .ok_or_else(|| ApiError::bad("Select an account"))?;
    let request =
        |method, path: &str| ordering(ctx.http(), method, path).bearer_auth(&account.access_token);
    let mut id = cart_reference(&input.cart_id, account).to_owned();
    if id.is_empty() {
        let data = value(request(Method::GET, "/orders")).await?;
        let carts: Vec<_> = data["orders"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|o| pending(o))
            .collect();
        if carts.len() != 1 {
            return Err(ApiError::bad(
                "Thanx did not list a unique pickup cart. Enter the phone cart ID once to link it.",
            ));
        }
        id = carts[0]["id"].as_str().unwrap_or_default().to_owned();
    }
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(ApiError::bad("Invalid cart ID"));
    }
    let path = format!("/orders/{id}");
    let data = value(request(Method::GET, &path)).await.map_err(|_| {
        ApiError::bad(
            "Could not open this cart. Check the account and enter the current phone cart ID.",
        )
    })?;
    if !pending(&data["order"]) || data["order"]["id"] != id {
        return Err(ApiError::bad("Expected a pending Abbot Kinney pickup cart"));
    }
    let items = scoops(ctx.http(), Some(input.item_id)).await?;
    let body = build_item(&items[0], &input.options, input.price_cents)?;
    if account.pickup_cart != id {
        let _guard = WRITING.lock().await;
        remember_cart(&ctx, &account.email, &id)?;
    }
    let added = request(Method::POST, &format!("{path}/items"))
        .json(&body)
        .send()
        .await
        .map_err(|_| {
            ApiError::bad("Check your Thanx cart before retrying. The add could not be confirmed.")
        })?;
    if !added.status().is_success() {
        return Err(ApiError::bad(
            "Thanx could not confirm the item. Check your cart.",
        ));
    }
    let checked = value(request(Method::POST, &format!("{path}/validate"))).await;
    let order = checked.as_ref().ok().map(|v| &v["order"]).filter(|o| {
        pending(o)
            && o["id"] == id
            && ["removed_items", "unavailable_items"]
                .iter()
                .all(|k| o[*k].as_array().is_some_and(Vec::is_empty))
    });
    // A closed shop can reject validation after the item has already been saved.
    // Read the cart again in that case. Never retry the item POST.
    let before = item_count(&data["order"], input.item_id);
    let confirmed = if let Some(o) = order {
        item_count(o, input.item_id) > before
    } else {
        value(request(Method::GET, &path))
            .await
            .ok()
            .is_some_and(|v| {
                let o = &v["order"];
                pending(o) && o["id"] == id && item_count(o, input.item_id) > before
            })
    };
    if confirmed && order.is_some() {
        tokio::spawn(crate::push::salt_straw_ready(ctx, caller.id));
    }
    Ok(Json(
        json!({"confirmed":confirmed,"validated":confirmed && order.is_some(),
        "total":order.and_then(|o|o["prices"]["total"].as_f64())}),
    ))
}

pub fn router() -> Router<Ctx> {
    Router::new()
        .route("/saltstraw", get(status))
        .route("/saltstraw/signup", post(signup))
        .route("/saltstraw/apk", post(open_apk))
        .route("/saltstraw/open-account", post(open_account))
        .route("/saltstraw/sign-in-screen", post(sign_in_screen))
        .route("/saltstraw/sign-in", post(sign_in::open))
        .route("/saltstraw/rewards", get(rewards))
        .route("/saltstraw/inbox", get(inbox))
        .route("/saltstraw/latest-email", get(latest))
        .route("/saltstraw/menu", get(menu))
        .route("/saltstraw/cart/items", post(add_item))
        .route("/saltstraw/accounts/{email}", delete(delete_account))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_account_reopens_only_on_its_phone_or_a_free_session() {
        let mut c = SaltStrawConfig {
            next_number: 12,
            ..Default::default()
        };
        let mut req = OpenAccount {
            device: "clone".into(),
            device_reset_ms: 12,
            email: "saved@example.test".into(),
        };
        let saved = SaltStrawAccount {
            email: req.email.clone(),
            device: req.device.clone(),
            device_reset_ms: 10,
            created_at: "2026-12-31T10:00:00Z".into(),
            pickup_cart: "keep".into(),
            opened_sign_in: "used".into(),
            ..Default::default()
        };
        c.accounts.push(saved.clone());
        assert!(req.select(&mut c, |_, _| true).is_err());
        let a = req.select(&mut c, |_, _| false).unwrap();
        assert_eq!(a.device_reset_ms, 12);
        assert_eq!(a.created_at, saved.created_at);
        assert_eq!(a.pickup_cart, "keep");
        assert_eq!(a.opened_sign_in, "used");
        assert!(a.sign_in_since_ms > 0);
        let since = a.sign_in_since_ms;
        assert_eq!(
            req.select(&mut c, |_, _| true).unwrap().sign_in_since_ms,
            since
        );
        assert_eq!(c.accounts.len(), 1);
        assert_eq!(c.next_number, 12);
        req.device = "other".into();
        c.accounts.push(SaltStrawAccount {
            email: "other@example.test".into(),
            device: req.device.clone(),
            device_reset_ms: 12,
            ..Default::default()
        });
        assert!(req.select(&mut c, |_, _| false).is_err());
        c.deleted_accounts.push(c.accounts.pop().unwrap());
        assert!(req.select(&mut c, |_, _| false).is_err());
        req.email = "other@example.test".into();
        assert!(req.select(&mut c, |_, _| false).is_err());
        req.email = "unknown@example.test".into();
        assert!(req.select(&mut c, |_, _| false).is_err());
    }

    #[test]
    fn screen_shortcut_is_scoped_to_the_active_device_account() {
        let mut c = SaltStrawConfig::default();
        c.accounts.push(SaltStrawAccount {
            device: "phone".into(),
            device_reset_ms: 15,
            email: "demo@example.test".into(),
            ..Default::default()
        });
        let mut data = json!({"device":"phone","device_reset_ms":15,"email":"demo@example.test","action":"navigate"});
        let mut req: ScreenRequest = serde_json::from_value(data.clone()).unwrap();
        assert!(req.account(&c).is_ok());
        req.email = "different@example.test".into();
        assert!(req.account(&c).is_err());
        req.email = "demo@example.test".into();
        req.device_reset_ms = 16;
        assert!(req.account(&c).is_err());
        req.device_reset_ms = 15;
        c.deleted_accounts.push(c.accounts.pop().unwrap());
        assert!(req.account(&c).is_err());
        data["action"] = json!("submit");
        assert!(serde_json::from_value::<ScreenRequest>(data).is_err());
    }

    #[test]
    fn session_survives_archival_until_the_same_device_is_reset() {
        let mut c = SaltStrawConfig::default();
        c.accounts.push(SaltStrawAccount {
            device: "second".into(),
            device_reset_ms: 7,
            ..Default::default()
        });
        assert!(in_use(&c, "second", 7));
        assert!(!in_use(&c, "first", 7));
        c.deleted_accounts.push(c.accounts.pop().unwrap());
        assert!(in_use(&c, "second", 7));
        assert!(!in_use(&c, "second", 8));
        let legacy = config(SaltStrawConfig {
            email: "old".into(),
            ..Default::default()
        });
        assert!(!in_use(&legacy, "first", 0));
        assert!(public_account(&legacy.accounts[0])
            .get("access_token")
            .is_none());
    }

    #[test]
    fn reports_only_named_rewards_and_distinguishes_unknown_from_empty() {
        assert_eq!(
            reward_names(&json!({"rewards":[{"name":"Example","code":"private"}]})),
            Some(vec!["Example".into()])
        );
        assert_eq!(reward_names(&json!([])), Some(vec![]));
        assert_eq!(reward_names(&json!({"error":"offline"})), None);
        assert_eq!(reward_names(&json!([{"code":"private"}])), None);
    }

    #[test]
    fn cart_links_are_per_account_and_can_be_replaced() {
        let account = SaltStrawAccount {
            pickup_cart: "saved".into(),
            ..Default::default()
        };
        assert_eq!(cart_reference("", &account), "saved");
        assert_eq!(cart_reference(" other ", &account), "other");
        assert_eq!(cart_reference("", &SaltStrawAccount::default()), "");
        let cart = json!({"items":[{"item_id":3,"quantity":2},{"item_id":1,"quantity":1}]});
        assert_eq!(item_count(&cart, 3), 2);
        assert_eq!(item_count(&cart, 4), 0);
    }

    #[test]
    fn checks_cart_scope() {
        let mut order =
            json!({"merchant_id":1095,"location_id":12659,"status":"pending","handoff":"pickup"});
        assert!(pending(&order));
        order["status"] = json!("submitted");
        assert!(!pending(&order));
    }

    #[test]
    fn validates_options_and_repeated_quantities() {
        let group = Group {
            id: 3,
            name: "Flavor".into(),
            required: false,
            min_selections: Some(1),
            max_selections: Some(2),
            options: vec![Choice {
                id: 14_212_296_400,
                name: "Vanilla".into(),
                price: 0.75,
                available_now: true,
                is_disabled: false,
                max_quantity: Some(2),
            }],
        };
        let scoop = Scoop {
            id: 1,
            name: "Double".into(),
            price: 9.25,
            groups: vec![group],
        };
        let option = 14_212_296_400;
        let body = build_item(&scoop, &[option, option], 1075).unwrap();
        assert_eq!(
            body["item"]["modifiers"],
            json!([{"id":3,"option_id":option,"quantity":2}])
        );
        assert!(build_item(&scoop, &[], 925).is_err());
        assert!(build_item(&scoop, &[option, 999], 1000).is_err());
        assert!(build_item(&scoop, &[option], 925).is_err());
        assert!(build_item(&scoop, &[option; 3], 1150).is_err());
    }

    #[tokio::test]
    #[ignore = "uses the live pickup menu"]
    async fn live_pickup() {
        let items = scoops(&reqwest::Client::new(), None).await.unwrap();
        for item in &items {
            println!(
                "{} {:?}",
                item.name,
                item.groups
                    .iter()
                    .map(|g| (&g.name, g.options.len()))
                    .collect::<Vec<_>>()
            );
        }
        let single = items.iter().find(|i| i.name == "Single Scoop").unwrap();
        let ids: Vec<_> = [
            "Chocolate Gooey Brownie",
            "Waffle Cone (on the side)",
            "Dark Chocolate Sauce",
            "Chocolate Sprinkles",
        ]
        .iter()
        .map(|name| {
            single
                .groups
                .iter()
                .flat_map(|g| &g.options)
                .find(|o| o.name == *name)
                .unwrap()
                .id
        })
        .collect();
        assert!(build_item(single, &ids[..1], 1040).is_err());
        assert!(build_item(single, &ids, 725).is_err());
        let body = build_item(single, &ids, 1040).unwrap();
        println!("{body}");
        assert_eq!(body["item"]["price"], 10.4);
        assert_eq!(body["item"]["modifiers"].as_array().unwrap().len(), 4);
    }
}
