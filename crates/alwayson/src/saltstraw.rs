use ao_core::{ApiError, ApiResult, Ctx};
use axum::{
    extract::{Query, State},
    routing::{delete, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const API: &str = "https://api.thanx.com";
const DUCKMAIL: &str = "https://api.duckmail.sbs";
const CLIENT_ID: &str = "5f5e3f062fe08303328ea044cf2144137090030ce77dd6ef319dd3ea9baa1e3d";
const LOCATION_ID: &str = "qeyj4rqc57qxk8d";
const ORDER_LOCATION_ID: &str = "12659";
const MENU_URL: &str = "https://order.thanx.com/saltandstraw?location=12659";
const DEFAULT_DOMAIN: &str = "niceground.shop";
const DEFAULT_PASSWORD: &str = "Lmao123!";

#[derive(Clone, Serialize, Deserialize, Default)]
struct SaltStrawAccount {
    email: String,
    password: String,
    access_token: String,
    mailbox_token: String,
    #[serde(default)]
    pickup_cart: String,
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
    password: Option<String>,
}
#[derive(Deserialize, Default)]
struct EmailQuery {
    email: Option<String>,
}
fn config(mut c: SaltStrawConfig) -> SaltStrawConfig {
    if c.accounts.is_empty() && !c.email.is_empty() {
        c.accounts.push(SaltStrawAccount {
            email: std::mem::take(&mut c.email),
            password: std::mem::take(&mut c.password),
            access_token: std::mem::take(&mut c.access_token),
            mailbox_token: String::new(),
            pickup_cart: String::new(),
            first_name: std::mem::take(&mut c.first_name),
            last_name: std::mem::take(&mut c.last_name),
            created_at: std::mem::take(&mut c.created_at),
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
    json!({"cart_linked":!a.pickup_cart.is_empty(),"email":a.email,"password":a.password,"first_name":a.first_name,"last_name":a.last_name,"created_at":a.created_at})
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
    let l = email.split('@').next().unwrap_or("salt");
    let p = format!("{l}-mailbox");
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
async fn signup(State(ctx): State<Ctx>, Json(i): Json<SignupRequest>) -> ApiResult<Json<Value>> {
    let pass = i
        .password
        .clone()
        .unwrap_or_else(|| DEFAULT_PASSWORD.into());
    if i.first_name.trim().is_empty() || i.last_name.trim().is_empty() || pass.len() < 8 {
        return Err(ApiError::bad(
            "First name, last name, and an 8-character password are required",
        ));
    }
    let mut c = config(ctx.module_config("saltstraw"));
    let explicit = i.email.clone().filter(|e| !e.trim().is_empty());
    let mut found = None;
    if let Some(e) = explicit {
        let m = mailbox(&ctx, e.trim()).await?;
        let b = json!({"user":{"email":e.trim(),"first_name":i.first_name.trim(),"last_name":i.last_name.trim(),"birth_date":{"year":2002,"month":1,"day":4}}});
        let out = value(
            api(&ctx, reqwest::Method::POST, "/users", None)
                .json(&b)
                .header("Content-Type", "application/json"),
        )
        .await?;
        found = Some((e, m, out));
    } else {
        for d in domains(&ctx, &c.domain).await {
            for n in c.next_number..c.next_number + 100 {
                let e = format!("salt{n}@{d}");
                if let Ok(m) = mailbox(&ctx, &e).await {
                    let b = json!({"user":{"email":e,"first_name":i.first_name.trim(),"last_name":i.last_name.trim(),"birth_date":{"year":2002,"month":1,"day":4}}});
                    if let Ok(out) = value(
                        api(&ctx, reqwest::Method::POST, "/users", None)
                            .json(&b)
                            .header("Content-Type", "application/json"),
                    )
                    .await
                    {
                        found = Some((e, m, out));
                        c.domain = d;
                        c.next_number = n + 1;
                        break;
                    }
                }
            }
            if found.is_some() {
                break;
            }
        }
    }
    let (e, m, out) = found.ok_or_else(|| {
        ApiError::bad("Could not create a Salt & Straw inbox/account on available domains")
    })?;
    let tok = out
        .pointer("/authorization/access_token")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::internal("Thanx signup returned no access token"))?
        .into();
    let a = SaltStrawAccount {
        email: e,
        password: pass,
        access_token: tok,
        mailbox_token: m,
        pickup_cart: String::new(),
        first_name: i.first_name,
        last_name: i.last_name,
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    c.accounts.push(a.clone());
    c.next_number = c.next_number.max(3);
    ctx.save_module_config("saltstraw", &c)
        .map_err(ApiError::internal)?;
    Ok(Json(
        json!({"account":public_account(&a),"message":"Salt & Straw account created. Select it to view rewards and inbox."}),
    ))
}
async fn delete_account(
    State(ctx): State<Ctx>,
    axum::extract::Path(email): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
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

async fn status(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let c = config(ctx.module_config("saltstraw"));
    let mut reward = Value::Null;
    let mut profile = Value::Null;
    if let Some(a) = c.accounts.first() {
        profile = value(api(
            &ctx,
            reqwest::Method::GET,
            "/users/me",
            Some(&a.access_token),
        ))
        .await?;
        reward = value(api(
            &ctx,
            reqwest::Method::GET,
            "/rewards",
            Some(&a.access_token),
        ))
        .await?
    }
    Ok(Json(
        json!({"accounts":c.accounts.iter().map(public_account).collect::<Vec<_>>(),"account":c.accounts.first().map(public_account),"profile":profile,"reward":reward,"domain":c.domain,"next_number":c.next_number,"menu_url":MENU_URL,"location":{"id":LOCATION_ID,"order_id":ORDER_LOCATION_ID,"name":"Abbot Kinney","address":"1357 Abbot Kinney Blvd, Venice, CA 90291"}}),
    ))
}
fn text(v: &Value) -> String {
    v.get("text")
        .and_then(Value::as_str)
        .or_else(|| v.get("intro").and_then(Value::as_str))
        .unwrap_or_default()
        .into()
}
async fn latest(State(ctx): State<Ctx>, Query(q): Query<EmailQuery>) -> ApiResult<Json<Value>> {
    let c = config(ctx.module_config("saltstraw"));
    let a = q
        .email
        .as_deref()
        .and_then(|e| c.accounts.iter().find(|a| a.email == e))
        .or_else(|| c.accounts.first())
        .ok_or_else(|| ApiError::bad("Create a Salt & Straw account first"))?;
    if a.mailbox_token.is_empty() {
        return Err(ApiError::bad("This account has no saved inbox"));
    }
    let l: Value = duck(
        &ctx,
        reqwest::Method::GET,
        "/messages",
        None,
        Some(&a.mailbox_token),
    )
    .await?;
    let xs = l
        .get("hydra:member")
        .and_then(Value::as_array)
        .ok_or_else(|| ApiError::internal("DuckMail returned no message list"))?;
    let s = xs
        .iter()
        .max_by_key(|x| {
            x.get("createdAt")
                .or_else(|| x.get("created_at"))
                .and_then(Value::as_str)
                .unwrap_or("")
        })
        .ok_or_else(|| ApiError::NotFound("No email has arrived yet".into()))?;
    let id = s
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::internal("DuckMail message id missing"))?;
    let d: Value = duck(
        &ctx,
        reqwest::Method::GET,
        &format!("/messages/{id}"),
        None,
        Some(&a.mailbox_token),
    )
    .await?;
    let t = text(&d);
    Ok(Json(
        json!({"account_email":a.email,"id":id,"subject":d.get("subject").cloned().unwrap_or(Value::Null),"text":t,"received_at":d.get("createdAt").or_else(||d.get("created_at")).cloned().unwrap_or(Value::Null)}),
    ))
}

// Only the public flavor preview is fetched here. Store inventory, cart and
// payment stay in the customer's browser on the merchant's ordering page.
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
    Ok(Json(
        json!({"confirmed":confirmed,"validated":confirmed && order.is_some(),
        "total":order.and_then(|o|o["prices"]["total"].as_f64())}),
    ))
}

pub fn router() -> Router<Ctx> {
    Router::new()
        .route("/saltstraw", get(status))
        .route("/saltstraw/signup", post(signup))
        .route("/saltstraw/latest-email", get(latest))
        .route("/saltstraw/menu", get(menu))
        .route("/saltstraw/cart/items", post(add_item))
        .route("/saltstraw/accounts/{email}", delete(delete_account))
}

#[cfg(test)]
mod tests {
    use super::*;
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
