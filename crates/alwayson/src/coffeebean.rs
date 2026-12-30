use crate::inbox::MailQuery;
use ao_core::{ApiError, ApiResult, Ctx};
use axum::{
    Json, Router,
    extract::{Query, State},
    routing::{delete, get, post},
};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Sha256;

const DUCKMAIL: &str = "https://api.duckmail.sbs";
const PUNCHH: &str = "https://mobileandroidcbtl.punchh.com/api2/mobile/users";
const PUNCHH_META: &str = "https://mobileandroidcbtl.punchh.com/api2/mobile/meta";
const DEFAULT_LOCATION_ID: u64 = 308877;
const CLIENT_ID: &str = "9149c33dcaf0e8088065c32157921c30a456be1715df9c8dbd5ffc49145fea64";
const HMAC_KEY: &str = "92e20e5a9db8a59dc6ac5b880e65d0e0fde4a4a29760dd6199a02de8b5d48184";
const DEFAULT_DOMAIN: &str = "niceground.shop";
const DEFAULT_PASSWORD: &str = "Lmao123!";
const OLO: &str = "https://ordering.api.olo.com/v1.1/";
const OLO_KEY: &str = "bxtSqBHUxE7ePZluXkhpbi2Vu2AXemq9";
// Matches the shipped Android app's Punchh SDK initialization.
const DEVICE_ID: &str = "coffeebean";
const PUNCHH_USER_AGENT: &str =
    "coffeebean/5.12.0/3957(Android;Google;sdk_gphone64_arm64;15;xhdpi)";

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
    #[serde(default)]
    punchh_token: String,
    #[serde(default)]
    olo_token: String,
    #[serde(default)]
    basket_id: String,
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
    #[serde(default)]
    pub location_id: Option<u64>,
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
            punchh_token: String::new(),
            olo_token: String::new(),
            basket_id: String::new(),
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

async fn locations(ctx: &Ctx) -> ApiResult<Vec<Value>> {
    let meta_path = format!("/api2/mobile/meta?client={CLIENT_ID}");
    let mut mac = Hmac::<Sha256>::new_from_slice(HMAC_KEY.as_bytes())
        .map_err(|e| ApiError::internal(e.to_string()))?;
    mac.update(meta_path.as_bytes());
    let digest = hex::encode(mac.finalize().into_bytes());
    let response = ctx
        .http()
        .get(PUNCHH_META)
        .query(&[("client", CLIENT_ID)])
        .header("Accept", "application/json")
        .header("x-pch-digest", digest)
        .header("punchh-app-device-id", "alwayson-location-catalog")
        .header("User-Agent", "coffeebean/5.12.0/3957(Android)")
        .send()
        .await
        .map_err(ApiError::from)?;
    let status = response.status();
    let text = response.text().await.map_err(ApiError::from)?;
    if !status.is_success() {
        return Err(ApiError::bad(format!(
            "Coffee Bean locations HTTP {status}"
        )));
    }
    let data: Value = serde_json::from_str(&text).map_err(ApiError::from)?;
    Ok(data
        .get("locations")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|l| {
            l.get("status")
                .and_then(Value::as_str)
                .is_none_or(|s| s == "approved")
        })
        .map(|l| {
            json!({
                "id": l.get("location_id").cloned().unwrap_or(Value::Null),
                "name": l.get("name").cloned().unwrap_or(Value::Null),
                "street": l.get("address").cloned().unwrap_or(Value::Null),
                "city": l.get("city").cloned().unwrap_or(Value::Null),
                "state": l.get("state").cloned().unwrap_or(Value::Null),
                "zip": l.get("post_code").cloned().unwrap_or(Value::Null),
                "phone": l.get("phone_number").cloned().unwrap_or(Value::Null),
                "latitude": l.get("latitude").cloned().unwrap_or(Value::Null),
                "longitude": l.get("longitude").cloned().unwrap_or(Value::Null),
                "store_number": l.get("store_number").cloned().unwrap_or(Value::Null),
            })
        })
        .collect())
}

async fn locations_route(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    Ok(Json(json!({"locations": locations(&ctx).await?})))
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
    let local = email.split('@').next().unwrap_or("coffeebean");
    let pass = format!("{local}-mailbox");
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

async fn signup(
    State(ctx): State<Ctx>,
    Json(input): Json<SignupRequest>,
) -> ApiResult<Json<Value>> {
    let password = input
        .password
        .clone()
        .unwrap_or_else(|| DEFAULT_PASSWORD.into());
    if input.first_name.trim().is_empty()
        || input.last_name.trim().is_empty()
        || password.len() < 8
        || input.birthday.trim().is_empty()
    {
        return Err(ApiError::bad(
            "First name, last name, birthday, and an 8-character password are required",
        ));
    }
    let mut cfg = config(ctx.module_config("coffeebean"));
    let location_id = input.location_id.unwrap_or(DEFAULT_LOCATION_ID);
    if location_id != DEFAULT_LOCATION_ID
        && !locations(&ctx)
            .await?
            .iter()
            .any(|l| l["id"].as_u64() == Some(location_id))
    {
        return Err(ApiError::bad("Select a valid Coffee Bean store"));
    }
    apk::before_signup(&ctx).await?;
    let explicit = input.email.clone().filter(|e| !e.trim().is_empty());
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
        .header(
            "punchh-app-device-id",
            format!(
                "alwayson-{}",
                chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
            ),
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
        mailbox_token,
        first_name: input.first_name,
        last_name: input.last_name,
        birthday: input.birthday,
        created_at: chrono::Utc::now().to_rfc3339(),
        location_id,
        punchh_token: String::new(),
        olo_token: String::new(),
        basket_id: String::new(),
    };
    cfg.accounts.push(a.clone());
    cfg.domain = domain;
    cfg.next_number = cfg.next_number + used + 1;
    ctx.save_module_config("coffeebean", &cfg)
        .map_err(ApiError::internal)?;
    Ok(Json(
        json!({"account":public_account(&a),"message":"Account created. Select it to view the inbox."}),
    ))
}
#[derive(Deserialize)]
struct OrderQuery {
    email: String,
    #[serde(default)]
    location_id: Option<u64>,
}
#[derive(Deserialize)]
struct CartRequest {
    email: String,
    location_id: u64,
    product_id: u64,
}
#[derive(Deserialize)]
struct CouponRequest {
    email: String,
    code: String,
}

fn sign(path: &str, body: &str) -> ApiResult<String> {
    let mut mac = Hmac::<Sha256>::new_from_slice(HMAC_KEY.as_bytes())
        .map_err(|e| ApiError::internal(e.to_string()))?;
    mac.update(format!("{path}{body}").as_bytes());
    Ok(hex::encode(mac.finalize().into_bytes()))
}

#[derive(Serialize)]
struct PunchhLoginUser<'a> {
    email: &'a str,
    password: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    gcm_token: Option<&'a str>,
}

#[derive(Serialize)]
struct PunchhLoginBody<'a> {
    user: PunchhLoginUser<'a>,
    client: &'a str,
}

async fn punchh_login(ctx: &Ctx, account: &CoffeeBeanAccount) -> ApiResult<String> {
    let (status, text) = punchh_login_request(ctx, account).await?;
    if status == reqwest::StatusCode::PRECONDITION_FAILED && verification_required_response(&text) {
        verify_from_inbox(ctx, account).await?;
        let (retry_status, retry_text) = punchh_login_request(ctx, account).await?;
        return parse_punchh_login(retry_status, &retry_text);
    }
    parse_punchh_login(status, &text)
}

fn verification_required_response(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    !text.contains("invalid_signature")
        && (text.is_empty() || text.contains("verif") || text.contains("precondition"))
}

async fn punchh_login_request(
    ctx: &Ctx,
    account: &CoffeeBeanAccount,
) -> ApiResult<(reqwest::StatusCode, String)> {
    let body = PunchhLoginBody {
        user: PunchhLoginUser {
            email: &account.email,
            password: &account.password,
            gcm_token: None,
        },
        client: CLIENT_ID,
    };
    let encoded = serde_json::to_string(&body).map_err(ApiError::from)?;
    let path = "/api2/mobile/users/login";
    let response = ctx
        .http()
        .post(format!("{PUNCHH}/login"))
        .body(encoded.clone())
        .header("Content-Type", "application/json; charset=utf-8")
        .header("Accept", "application/json")
        .header("Accept-Language", "en")
        .header("x-pch-digest", sign(&path, &encoded)?)
        .header("punchh-app-device-id", DEVICE_ID)
        .header("User-Agent", PUNCHH_USER_AGENT)
        .send()
        .await
        .map_err(ApiError::from)?;
    let status = response.status();
    let text = response.text().await.map_err(ApiError::from)?;
    Ok((status, text))
}

fn parse_punchh_login(status: reqwest::StatusCode, text: &str) -> ApiResult<String> {
    if !status.is_success() {
        return Err(ApiError::bad(format!(
            "Coffee Bean login failed ({status})."
        )));
    }
    let value: Value = serde_json::from_str(text).map_err(ApiError::from)?;
    value
        .pointer("/authorization/access_token")
        .and_then(Value::as_str)
        .or_else(|| value.pointer("/access_token/token").and_then(Value::as_str))
        .map(str::to_owned)
        .ok_or_else(|| ApiError::bad("Coffee Bean login returned no access token"))
}

fn valid_verification_link(value: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(value) else {
        return false;
    };
    matches!(url.scheme(), "http" | "https")
        && matches!(
            url.host_str(),
            Some("coffeebeanrewards.com") | Some("www.coffeebeanrewards.com")
        )
        && url.path().starts_with("/verify/")
        && url.path().len() > "/verify/".len()
}

async fn verify_from_inbox(ctx: &Ctx, account: &CoffeeBeanAccount) -> ApiResult<()> {
    if account.mailbox_token.trim().is_empty() {
        return Err(ApiError::bad(
            "Coffee Bean account is unverified, but it has no saved DuckMail mailbox token",
        ));
    }
    let Json(data) = crate::inbox::inbox(
        ctx,
        "coffeebean",
        &account.email,
        &account.mailbox_token,
        None,
        false,
    )
    .await?;
    let messages = data["messages"].as_array().cloned().unwrap_or_default();
    let mut found_verification_email = false;
    for row in messages {
        let Some(id) = row["id"].as_str() else {
            continue;
        };
        let Json(detail) = crate::inbox::inbox(
            ctx,
            "coffeebean",
            &account.email,
            &account.mailbox_token,
            Some(id),
            false,
        )
        .await?;
        let Some(link) = detail["verification_link"].as_str() else {
            continue;
        };
        found_verification_email = true;
        if !valid_verification_link(link) {
            continue;
        }
        let response = ctx
            .http()
            .get(link)
            .header("Accept", "text/html,application/xhtml+xml")
            .header("User-Agent", "AlwaysOn Coffee Bean verification")
            .send()
            .await
            .map_err(ApiError::from)?;
        // The legacy Punchh verifier can apply the verification and then return an HTML 500.
        // The retry below is the authoritative check that the account is now verified.
        let _status = response.status();
        return Ok(());
    }
    if found_verification_email {
        Err(ApiError::bad(
            "Coffee Bean verification email was found, but it did not contain a valid verification link",
        ))
    } else {
        Err(ApiError::bad(
            "Coffee Bean verification email was not found in the account's DuckMail inbox",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_digest_matches_captured_android_request() {
        let body = PunchhLoginBody {
            user: PunchhLoginUser {
                email: "cb5@niceground.shop",
                password: "Lmao123!",
                gcm_token: Some("test-gcm-token"),
            },
            client: CLIENT_ID,
        };
        let encoded = serde_json::to_string(&body).unwrap();
        assert_eq!(
            encoded,
            format!(
                "{{\"user\":{{\"email\":\"cb5@niceground.shop\",\"password\":\"Lmao123!\",\"gcm_token\":\"{}\"}},\"client\":\"{}\"}}",
                body.user.gcm_token.unwrap(),
                CLIENT_ID
            )
        );
        assert_eq!(
            sign("/api2/mobile/users/login", &encoded).unwrap(),
            "7654ba1ad04a0da7ab7024f573c1f26d7a3e716af8a7b634e56eb72dcb2114cf"
        );
    }

    #[test]
    fn login_without_push_token_matches_android_sdk_shape() {
        let body = PunchhLoginBody {
            user: PunchhLoginUser {
                email: "cb5@niceground.shop",
                password: "Lmao123!",
                gcm_token: None,
            },
            client: CLIENT_ID,
        };
        let encoded = serde_json::to_string(&body).unwrap();
        assert_eq!(
            encoded,
            format!(
                "{{\"user\":{{\"email\":\"cb5@niceground.shop\",\"password\":\"Lmao123!\"}},\"client\":\"{}\"}}",
                CLIENT_ID
            )
        );
        assert_eq!(
            sign("/api2/mobile/users/login", &encoded).unwrap(),
            "72a835d2cb55945388dc55614e0362409f249bd8a1afc6eb3f609dce0f4b9a83"
        );
    }

    #[test]
    fn recognizes_only_coffee_bean_verification_links() {
        assert!(valid_verification_link(
            "https://www.coffeebeanrewards.com/verify/example-token"
        ));
        assert!(valid_verification_link(
            "http://coffeebeanrewards.com/verify/example-token"
        ));
        assert!(!valid_verification_link(
            "https://coffeebeanrewards.com/account"
        ));
        assert!(!valid_verification_link(
            "https://coffeebeanrewards.com/verify/"
        ));
        assert!(!valid_verification_link(
            "https://example.com/verify/example-token"
        ));
    }

    #[test]
    fn does_not_treat_invalid_signature_as_verification_required() {
        assert!(!verification_required_response(
            r#"{"errors":{"invalid_signature":["Signature doesn't match"]}}"#
        ));
        assert!(verification_required_response(
            r#"{"errors":{"email":["Email verification is required"]}}"#
        ));
    }
}

async fn olo<T: serde::de::DeserializeOwned>(
    ctx: &Ctx,
    method: reqwest::Method,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> ApiResult<T> {
    let mut request = ctx
        .http()
        .request(method, format!("{OLO}{path}"))
        .header("Authorization", format!("OloKey {OLO_KEY}"))
        .header("x-device-id", DEVICE_ID)
        .header("Accept", "application/json");
    if let Some(t) = token {
        request = request.header("x-olo-user-token", t);
    }
    if let Some(b) = body {
        request = request.json(&b);
    }
    let response = request.send().await.map_err(ApiError::from)?;
    let status = response.status();
    let text = response.text().await.map_err(ApiError::from)?;
    if !status.is_success() {
        return Err(ApiError::bad(format!(
            "Coffee Bean ordering HTTP {status}: {}",
            text.chars().take(300).collect::<String>()
        )));
    }
    serde_json::from_str(&text).map_err(ApiError::from)
}

async fn account_with_auth(
    ctx: &Ctx,
    email: &str,
) -> ApiResult<(CoffeeBeanConfig, usize, CoffeeBeanAccount)> {
    let mut c = config(ctx.module_config("coffeebean"));
    let i = c
        .accounts
        .iter()
        .position(|a| a.email.eq_ignore_ascii_case(email))
        .ok_or_else(|| ApiError::NotFound("Coffee Bean account not found".into()))?;
    let mut a = c.accounts[i].clone();
    if a.punchh_token.is_empty() {
        a.punchh_token = punchh_login(ctx, &a).await?;
    }
    if a.olo_token.is_empty() {
        let v: Value = olo(
            ctx,
            reqwest::Method::POST,
            "users/getorcreate",
            None,
            Some(json!({"provider":"punchh","providertoken":a.punchh_token})),
        )
        .await?;
        a.olo_token = v["authtoken"]
            .as_str()
            .ok_or_else(|| ApiError::bad("Ordering login returned no token"))?
            .into();
    }
    c.accounts[i] = a.clone();
    ctx.save_module_config("coffeebean", &c)
        .map_err(ApiError::internal)?;
    Ok((c, i, a))
}

async fn vendor(ctx: &Ctx, location_id: u64) -> ApiResult<Value> {
    let shops = locations(ctx).await?;
    let store = shops
        .iter()
        .find(|s| s["id"].as_u64() == Some(location_id))
        .ok_or_else(|| ApiError::bad("Select a valid Coffee Bean store"))?;
    let reference = store["store_number"].as_str().unwrap_or_default();
    let v: Value = olo(
        ctx,
        reqwest::Method::GET,
        &format!("restaurants/byref/{reference}"),
        None,
        None,
    )
    .await?;
    v["restaurants"]
        .as_array()
        .and_then(|a| a.first())
        .cloned()
        .ok_or_else(|| ApiError::bad("This Coffee Bean store is not available for pickup ordering"))
}

async fn menu(State(ctx): State<Ctx>, Query(q): Query<OrderQuery>) -> ApiResult<Json<Value>> {
    let location_id = q.location_id.unwrap_or(DEFAULT_LOCATION_ID);
    let (_, _, account) = account_with_auth(&ctx, &q.email).await?;
    let restaurant = vendor(&ctx, location_id).await?;
    let id = restaurant["id"]
        .as_u64()
        .ok_or_else(|| ApiError::bad("Ordering store has no ID"))?;
    let raw: Value = olo(
        &ctx,
        reqwest::Method::GET,
        &format!("restaurants/{id}/menu"),
        Some(&account.olo_token),
        None,
    )
    .await?;
    let categories = raw["categories"].as_array().into_iter().flatten().filter_map(|c| {
        let products = c["products"].as_array()?.iter().filter(|p| p["availability"]["now"] == true && p["availability"]["isdisabled"] != true).map(|p| json!({"id":p["id"],"name":p["name"],"category":c["name"],"description":p["description"],"price":p["cost"]})).collect::<Vec<_>>();
        (!products.is_empty()).then(|| json!({"name":c["name"],"products":products}))
    }).collect::<Vec<_>>();
    Ok(Json(json!({"location":restaurant,"categories":categories})))
}

async fn add_to_cart(
    State(ctx): State<Ctx>,
    Json(input): Json<CartRequest>,
) -> ApiResult<Json<Value>> {
    let (mut c, i, account) = account_with_auth(&ctx, &input.email).await?;
    let restaurant = vendor(&ctx, input.location_id).await?;
    let vendor_id = restaurant["id"]
        .as_u64()
        .ok_or_else(|| ApiError::bad("Ordering store has no ID"))?;
    let options: Value = olo(
        &ctx,
        reqwest::Method::GET,
        &format!("products/{}/options", input.product_id),
        Some(&account.olo_token),
        None,
    )
    .await?;
    let regular_option = options["optiongroups"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|group| group["options"].as_array().into_iter().flatten())
        .find(|option| {
            option["name"]
                .as_str()
                .is_some_and(|name| name.eq_ignore_ascii_case("regular"))
        })
        .and_then(|option| option["id"].as_u64())
        .ok_or_else(|| ApiError::bad("This drink does not offer a regular size"))?;
    let basket: Value = if account.basket_id.is_empty() {
        olo(
            &ctx,
            reqwest::Method::POST,
            "baskets/create",
            Some(&account.olo_token),
            Some(json!({"vendorid":vendor_id,"authtoken":account.olo_token})),
        )
        .await?
    } else {
        olo(
            &ctx,
            reqwest::Method::GET,
            &format!("baskets/{}", account.basket_id),
            Some(&account.olo_token),
            None,
        )
        .await?
    };
    let basket_id = basket["id"]
        .as_str()
        .ok_or_else(|| ApiError::bad("Ordering basket has no ID"))?
        .to_owned();
    let updated: Value = olo(
        &ctx,
        reqwest::Method::POST,
        &format!("baskets/{basket_id}/products"),
        Some(&account.olo_token),
        Some(
            json!({"productid":input.product_id,"quantity":1,"options":regular_option.to_string()}),
        ),
    )
    .await?;
    c.accounts[i].basket_id = basket_id;
    ctx.save_module_config("coffeebean", &c)
        .map_err(ApiError::internal)?;
    Ok(Json(updated))
}

async fn apply_coupon(
    State(ctx): State<Ctx>,
    Json(input): Json<CouponRequest>,
) -> ApiResult<Json<Value>> {
    let (_, _, account) = account_with_auth(&ctx, &input.email).await?;
    if account.basket_id.is_empty() {
        return Err(ApiError::bad("Add a drink to the cart first"));
    }
    let updated: Value = if input.code.trim().is_empty()
        || input.code.eq_ignore_ascii_case("free")
        || input.code.eq_ignore_ascii_case("free regular drink")
    {
        let schemes: Value = olo(
            &ctx,
            reqwest::Method::GET,
            &format!("baskets/{}/loyaltyschemes", account.basket_id),
            Some(&account.olo_token),
            None,
        )
        .await?;
        let membership_id = schemes["schemes"][0]["membership"]["id"]
            .as_u64()
            .ok_or_else(|| ApiError::bad("Coffee Bean rewards membership is unavailable"))?;
        let qualifying: Value = olo(
            &ctx,
            reqwest::Method::GET,
            &format!(
                "baskets/{}/loyaltyrewards/qualifying?authtoken={}&membershipid={}",
                account.basket_id, account.olo_token, membership_id
            ),
            Some(&account.olo_token),
            None,
        )
        .await?;
        let reward = qualifying["rewards"]
            .as_array()
            .and_then(|rewards| {
                rewards.iter().find(|reward| {
                    reward["label"]
                        .as_str()
                        .is_some_and(|label| label.to_ascii_lowercase().contains("free regular"))
                })
            })
            .ok_or_else(|| ApiError::bad("No free regular drink reward is available"))?;
        let reference = reward["reference"]
            .as_str()
            .ok_or_else(|| ApiError::bad("Coffee Bean reward has no reference"))?;
        olo(
            &ctx,
            reqwest::Method::PUT,
            &format!("baskets/{}/loyaltyrewards/byref", account.basket_id),
            Some(&account.olo_token),
            Some(json!({"membershipid": membership_id, "references": [reference]})),
        )
        .await?
    } else {
        olo(
            &ctx,
            reqwest::Method::PUT,
            &format!("baskets/{}/coupon", account.basket_id),
            Some(&account.olo_token),
            Some(json!({"couponcode": input.code})),
        )
        .await?
    };
    Ok(Json(updated))
}

async fn delete_account(
    State(ctx): State<Ctx>,
    axum::extract::Path(email): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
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
    let shops = locations(&ctx).await.unwrap_or_default();
    let selected = shops.iter().find(|s| s["id"].as_u64() == Some(DEFAULT_LOCATION_ID)).cloned().unwrap_or_else(|| json!({"id": DEFAULT_LOCATION_ID, "name": "Third St Promenade, Santa Monica", "street": "1312 Third St Promenade", "city": "Santa Monica", "state": "CA", "zip": "90401"}));
    Ok(Json(
        json!({"accounts":c.accounts.iter().map(public_account).collect::<Vec<_>>(),"account":c.accounts.first().map(public_account),"domain":c.domain,"next_number":c.next_number,"location":selected,"locations":shops}),
    ))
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

mod apk;
pub fn router() -> Router<Ctx> {
    Router::new()
        .route("/coffeebean", get(status))
        .route("/coffeebean/apk", post(apk::run))
        .route("/coffeebean/order", get(apk::latest).post(apk::prepare))
        .route("/coffeebean/order/payment", post(apk::watch_payment))
        .route("/coffeebean/locations", get(locations_route))
        .route("/coffeebean/signup", post(signup))
        .route("/coffeebean/inbox", get(inbox))
        .route("/coffeebean/latest-email", get(latest_email))
        .route("/coffeebean/accounts/{email}", delete(delete_account))
        .route("/coffeebean/menu", get(menu))
        .route("/coffeebean/cart/items", post(add_to_cart))
        .route("/coffeebean/cart/coupon", post(apply_coupon))
}
