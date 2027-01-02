use crate::accounts::{Account, Ledger};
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
const CLIENT_ID: &str = "5f5e3f062fe08303328ea044cf2144137090030ce77dd6ef319dd3ea9baa1e3d";
const LOCATION_ID: &str = "qeyj4rqc57qxk8d";
const ORDER_LOCATION_ID: &str = "12659";
const MENU_URL: &str = "https://order.thanx.com/saltandstraw?location=12659";

static WRITING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Serialize, Deserialize, Default)]
struct SaltStrawAccount {
    email: String,
    #[serde(default)]
    password: String,
    access_token: String,
    #[serde(flatten)]
    mailbox: crate::mail::Mailbox,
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
    #[serde(default)]
    card_added: bool,
    #[serde(default)]
    birthday: Option<chrono::NaiveDate>,
    first_name: String,
    last_name: String,
    created_at: String,
}
type SaltStrawConfig = Ledger<SaltStrawAccount>;

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Legacy {
    email: String,
    password: String,
    access_token: String,
    first_name: String,
    last_name: String,
    created_at: String,
    last_order_submitted_at: String,
}

#[derive(Deserialize)]
struct SignupRequest {
    first_name: String,
    last_name: String,
    email: Option<String>,
    #[serde(default)]
    existing_inbox: bool,
    device: String,
    device_reset_ms: i64,
}
impl Account for SaltStrawAccount {
    const SERVICE: &'static str = "saltstraw";
    const NAME: &'static str = "Salt & Straw";
    type Legacy = Legacy;

    fn migrate(c: &mut Legacy) -> Option<Self> {
        (!c.email.is_empty()).then(|| SaltStrawAccount {
            email: std::mem::take(&mut c.email),
            password: std::mem::take(&mut c.password),
            access_token: std::mem::take(&mut c.access_token),
            first_name: std::mem::take(&mut c.first_name),
            last_name: std::mem::take(&mut c.last_name),
            created_at: std::mem::take(&mut c.created_at),
            ..Default::default()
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
        json!({"birthday":self.birthday,"card_added":self.card_added,"cart_linked":!self.pickup_cart.is_empty(),"email":self.email,"device":self.device,"device_reset_ms":self.device_reset_ms,"first_name":self.first_name,"last_name":self.last_name,"created_at":self.created_at})
    }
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
// Account removal is archival. Only a successful OS reset releases a device.
fn in_use(c: &SaltStrawConfig, device: &str, reset_ms: i64) -> bool {
    c.history()
        .any(|a| !a.device.is_empty() && a.device == device && a.device_reset_ms == reset_ms)
}

fn available(c: &SaltStrawConfig, email: &str) -> bool {
    !c.history().any(|a| a.email.eq_ignore_ascii_case(email))
}

async fn inbox_choices(State(ctx): State<Ctx>) -> ApiResult<Json<Vec<String>>> {
    let c = SaltStrawConfig::load(&ctx);
    Ok(Json(
        crate::mail::existing_agentmail(&ctx)
            .await?
            .into_iter()
            .map(|(email, _)| email)
            .filter(|email| available(&c, email))
            .collect(),
    ))
}

async fn signup(
    State(ctx): State<Ctx>,
    scopes: Option<axum::Extension<crate::tokens::TokenScopes>>,
    Json(i): Json<SignupRequest>,
) -> ApiResult<Json<Value>> {
    if i.existing_inbox
        && scopes.is_some_and(|axum::Extension(scopes)| !scopes.0.iter().any(|s| s == "agentmail"))
    {
        return Err(ApiError::Unauthorized);
    }
    if i.first_name.trim().is_empty() || i.last_name.trim().is_empty() {
        return Err(ApiError::bad("First and last names are required"));
    }
    let _guard = WRITING
        .try_lock()
        .map_err(|_| ApiError::Conflict("A Salt & Straw account update is in progress".into()))?;
    let mut c = SaltStrawConfig::load(&ctx);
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
    let (email, mailbox) = if i.existing_inbox {
        let selected = i.email.as_deref().unwrap_or_default().trim();
        // Resolve against the provider again under the signup lock. Never trust a client ID.
        crate::mail::existing_agentmail(&ctx)
            .await?
            .into_iter()
            .find(|(email, _)| email.eq_ignore_ascii_case(selected) && available(&c, email))
            .ok_or_else(|| {
                ApiError::bad(
                    "Choose an available AgentMail inbox that hasn't been used for Salt & Straw.",
                )
            })?
    } else {
        crate::mail::create(&ctx, i.email.as_deref()).await?
    };
    // Submit once. A failed response may still mean the merchant created an account.
    use chrono::Datelike;
    let date = crate::account_defaults::AccountDefaults::load(&ctx).birthday;
    let body = json!({"user":{"email":email,"first_name":i.first_name.trim(),"last_name":i.last_name.trim(),"birth_date":{"year":date.year(),"month":date.month(),"day":date.day()}}});
    let out = value(api(&ctx, reqwest::Method::POST, "/users", None).json(&body)).await?;
    let access_token = out
        .pointer("/authorization/access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::internal("Thanx signup returned no access token"))?
        .into();
    let a = SaltStrawAccount {
        birthday: Some(date),
        email,
        access_token,
        mailbox,
        device: i.device,
        device_reset_ms: device.last_reset_ms,
        first_name: i.first_name.trim().into(),
        last_name: i.last_name.trim().into(),
        created_at: chrono::Utc::now().to_rfc3339(),
        ..Default::default()
    };
    c.record(&ctx, a)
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
        let mut saved = SaltStrawConfig::load(&ctx);
        let account = req.select(&mut saved, |id, reset| {
            ao_extras::android::has_device_session(&ctx, id, reset)
        })?;
        let live =
            ao_extras::android::open_salt_straw(ctx.clone(), req.device, req.device_reset_ms)
                .await?;
        let response = json!({"instance": live, "account": account.public()});
        saved.save(&ctx)?;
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
    Cards,
    /// Open Saved Cards and add the synthetic test card in one run.
    AddCard,
    Scoop,
    Cart,
    Navigate,
    FillEmail,
    /// Navigate, fill the empty email field and click Continue in one run.
    Auto,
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
        let mut c = SaltStrawConfig::load(&ctx);
        let account = req.account(&c)?;
        let email = account.email.clone();
        let fill = matches!(req.action, ScreenAction::FillEmail | ScreenAction::Auto)
            .then_some(account.email.as_str());
        let mode = match req.action {
            ScreenAction::Auto => Some("auto"),
            ScreenAction::Cards => Some("cards"),
            ScreenAction::AddCard => Some("card"),
            ScreenAction::Scoop => Some("scoop"),
            ScreenAction::Cart => Some("cart"),
            _ => None,
        };
        let result = if matches!(req.action, ScreenAction::AddCard) {
            ao_extras::android::salt_card_screen(&ctx, &account.device, account.device_reset_ms).await
        } else {
            ao_extras::android::salt_screen(&ctx, &account.device, account.device_reset_ms, fill, mode)
                .await
        };
        // Record only the confirmed outcome. An unverified or manual result
        // leaves the flag unset so the next run can retry or the user can finish.
        if matches!(req.action, ScreenAction::AddCard) {
            if result.as_ref().map(|v| v["state"] == json!("card_added")).unwrap_or(false) {
                if let Some(a) = c.accounts.iter_mut().find(|a| a.email == email) {
                    a.card_added = true;
                    c.save(&ctx)?;
                }
            }
        }
        result.map(Json)
    })
    .await
    .map_err(|_| ApiError::internal("The Android shortcut was interrupted."))?
}

async fn delete_account(
    State(ctx): State<Ctx>,
    axum::extract::Path(email): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    let _guard = WRITING.lock().await;
    SaltStrawConfig::load(&ctx).archive(&ctx, &email)
}

pub(crate) fn counts(ctx: &Ctx) -> crate::stats::Counts {
    SaltStrawConfig::load(ctx).counts()
}

async fn status(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let c = SaltStrawConfig::load(&ctx);
    // A saved session can be resumed without making a merchant request.
    let archived = c
        .deleted_accounts
        .iter()
        .filter(|a| !a.device.is_empty())
        .map(|a| json!({"device":a.device,"device_reset_ms":a.device_reset_ms}))
        .collect::<Vec<_>>();
    let mut data = c.status(&ctx);
    data["sign_in_screen"] = json!(ao_extras::android::SALT_SCREEN_AVAILABLE);
    data["archived_sessions"] = json!(archived);
    data["menu_url"] = json!(MENU_URL);
    data["location"] = json!({"id":LOCATION_ID,"order_id":ORDER_LOCATION_ID,"name":"Abbot Kinney","address":"1357 Abbot Kinney Blvd, Venice, CA 90291"});
    Ok(Json(data))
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
    let c = SaltStrawConfig::load(&ctx);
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
    let c = SaltStrawConfig::load(&ctx);
    let (account, mut data) = c.mail(&ctx, &q, latest).await?;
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
    let mut saved = SaltStrawConfig::load(ctx);
    let account = saved
        .accounts
        .iter_mut()
        .find(|a| a.email == email)
        .ok_or_else(|| ApiError::bad("Account removed"))?;
    account.pickup_cart = id.to_owned();
    saved.save(ctx)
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

/// Pick the smallest valid option set for one scoop: the first option of each
/// group, repeated to satisfy its minimum selections.
fn default_scoop_selection(scoop: &Scoop) -> (Vec<u64>, i64) {
    let mut options = Vec::new();
    let mut price = cents(scoop.price);
    for group in &scoop.groups {
        let reps = group.min_selections.unwrap_or(1).max(1);
        for option in group.options.iter().take(reps) {
            options.push(option.id);
            price += cents(option.price);
        }
    }
    (options, price)
}

/// Add one item to the account's pending Abbot Kinney pickup cart and confirm
/// it. Shared by the manual cart endpoint and the automated order flow.
async fn add_cart_item(
    ctx: &Ctx,
    account: &SaltStrawAccount,
    cart_id: &str,
    item_id: u64,
    options: &[u64],
    price_cents: i64,
) -> ApiResult<Value> {
    use reqwest::Method;
    let request =
        |method, path: &str| ordering(ctx.http(), method, path).bearer_auth(&account.access_token);
    let mut id = cart_reference(cart_id, account).to_owned();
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
    let items = scoops(ctx.http(), Some(item_id)).await?;
    let body = build_item(&items[0], options, price_cents)?;
    if account.pickup_cart != id {
        let _guard = WRITING.lock().await;
        remember_cart(ctx, &account.email, &id)?;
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
    let before = item_count(&data["order"], item_id);
    let confirmed = if let Some(o) = order {
        item_count(o, item_id) > before
    } else {
        value(request(Method::GET, &path))
            .await
            .ok()
            .is_some_and(|v| {
                let o = &v["order"];
                pending(o) && o["id"] == id && item_count(o, item_id) > before
            })
    };
    Ok(json!({"confirmed":confirmed,"validated":confirmed && order.is_some(),
    "total":order.and_then(|o|o["prices"]["total"].as_f64())}))
}

async fn add_item(
    State(ctx): State<Ctx>,
    axum::Extension(caller): axum::Extension<crate::auth::AuthedDevice>,
    Json(input): Json<CartRequest>,
) -> ApiResult<Json<Value>> {
    let config = SaltStrawConfig::load(&ctx);
    let account = config
        .accounts
        .iter()
        .find(|a| a.email == input.email)
        .ok_or_else(|| ApiError::bad("Select an account"))?;
    let result = add_cart_item(
        &ctx,
        account,
        &input.cart_id,
        input.item_id,
        &input.options,
        input.price_cents,
    )
    .await?;
    if result["validated"] == json!(true) {
        tokio::spawn(crate::push::salt_straw_ready(ctx, caller.id));
    }
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OrderRequest {
    device: String,
    device_reset_ms: i64,
    #[serde(default)]
    coupon: String,
}

/// Automated order: build one default single-scoop pickup cart, then drive the
/// in-app checkout toward the card entry step. The order is never submitted;
/// the final tap stays with the user.
async fn order(
    State(ctx): State<Ctx>,
    Json(req): Json<OrderRequest>,
) -> ApiResult<Json<Value>> {
    let config = SaltStrawConfig::load(&ctx);
    let account = config
        .accounts
        .iter()
        .find(|a| {
            !req.device.is_empty()
                && a.device == req.device
                && a.device_reset_ms == req.device_reset_ms
        })
        .ok_or_else(|| {
            ApiError::Conflict("This device session changed. Refresh Salt & Straw.".into())
        })?;
    let scoops = scoops(ctx.http(), None).await?;
    let scoop = &scoops[0];
    let (options, price) = default_scoop_selection(scoop);
    let cart = add_cart_item(&ctx, account, "", scoop.id, &options, price).await?;
    let coupon = req.coupon.trim();
    let screen = ao_extras::android::salt_order_screen(
        &ctx,
        &account.device,
        account.device_reset_ms,
        if coupon.is_empty() { None } else { Some(coupon) },
    )
    .await?;
    Ok(Json(json!({"cart": cart, "screen": screen})))
}

pub fn router() -> Router<Ctx> {
    Router::new()
        .route("/saltstraw", get(status))
        .route("/saltstraw/inboxes", get(inbox_choices))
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
        .route("/saltstraw/order", post(order))
        .route("/saltstraw/accounts/{email}", delete(delete_account))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn existing_inboxes_exclude_saved_and_archived_addresses() {
        let mut c = SaltStrawConfig::default();
        c.accounts.push(SaltStrawAccount {
            email: "one@example.test".into(),
            ..Default::default()
        });
        assert!(!available(&c, "ONE@example.test"));
        c.deleted_accounts = std::mem::take(&mut c.accounts);
        assert!(!available(&c, "one@example.test"));
        assert!(available(&c, "two@example.test"));
    }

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
        let mut legacy = SaltStrawConfig::default();
        legacy.accounts.push(
            SaltStrawAccount::migrate(&mut Legacy {
                email: "old".into(),
                ..Default::default()
            })
            .unwrap(),
        );
        assert!(!in_use(&legacy, "first", 0));
        assert!(legacy.accounts[0].public().get("access_token").is_none());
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

    #[test]
    fn default_single_scoop_picks_the_first_valid_options() {
        let scoop = Scoop {
            id: 7,
            name: "Single Scoop".into(),
            price: 5.5,
            groups: vec![
                Group {
                    id: 1,
                    name: "Ice Cream Flavors".into(),
                    required: true,
                    min_selections: Some(1),
                    max_selections: Some(1),
                    options: vec![
                        Choice { id: 11, name: "Vanilla".into(), price: 0.0, available_now: true, is_disabled: false, max_quantity: Some(1) },
                        Choice { id: 12, name: "Chocolate".into(), price: 0.5, available_now: true, is_disabled: false, max_quantity: Some(1) },
                    ],
                },
                Group {
                    id: 2,
                    name: "Toppings".into(),
                    required: false,
                    min_selections: Some(0),
                    max_selections: Some(3),
                    options: vec![
                        Choice { id: 21, name: "Sprinkles".into(), price: 0.75, available_now: true, is_disabled: false, max_quantity: Some(2) },
                    ],
                },
            ],
        };
        let (options, price) = default_scoop_selection(&scoop);
        assert_eq!(options, vec![11, 21]);
        assert_eq!(price, 550 + 75);
    }

    #[test]
    fn order_request_defaults_the_coupon_and_rejects_unknown_fields() {
        let req: OrderRequest = serde_json::from_value(json!({
            "device": "phone", "device_reset_ms": 15
        })).unwrap();
        assert_eq!(req.coupon, "");
        let strict: Result<OrderRequest, _> = serde_json::from_value(json!({
            "device": "phone", "device_reset_ms": 15, "extra": 1
        }));
        assert!(strict.is_err());
    }
}
