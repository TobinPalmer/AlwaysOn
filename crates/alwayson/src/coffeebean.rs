use ao_core::{ApiError, ApiResult, Ctx};
use axum::{
    extract::State,
    routing::{get, post},
    Json, Router,
};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;

const DUCKMAIL: &str = "https://api.duckmail.sbs";
const PUNCHH: &str = "https://mobileandroidcbtl.punchh.com/api2/mobile/users";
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
}

#[derive(Deserialize)]
pub struct SignupRequest {
    pub first_name: String,
    pub last_name: String,
    pub email: Option<String>,
    pub password: String,
    pub birthday: String,
}

fn public_account(a: &CoffeeBeanAccount) -> Value {
    json!({"email": a.email, "first_name": a.first_name, "last_name": a.last_name,
        "birthday": a.birthday, "created_at": a.created_at})
}

async fn duck<T: serde::de::DeserializeOwned>(
    ctx: &Ctx,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
    token: Option<&str>,
) -> ApiResult<T> {
    let mut req = ctx
        .http()
        .request(method, format!("{DUCKMAIL}{path}"))
        .header("Accept", "application/json");
    if let Some(t) = token {
        req = req.bearer_auth(t);
    }
    if let Some(b) = body {
        req = req.json(&b);
    }
    let res = req.send().await.map_err(ApiError::from)?;
    let status = res.status();
    let text = res.text().await.map_err(ApiError::from)?;
    if !status.is_success() {
        return Err(ApiError::internal(format!(
            "DuckMail HTTP {status}: {text}"
        )));
    }
    serde_json::from_str(&text).map_err(ApiError::from)
}

async fn signup(
    State(ctx): axum::extract::State<Ctx>,
    Json(input): Json<SignupRequest>,
) -> ApiResult<Json<Value>> {
    if input.first_name.trim().is_empty()
        || input.last_name.trim().is_empty()
        || input.password.len() < 8
        || input.birthday.trim().is_empty()
    {
        return Err(ApiError::bad(
            "First name, last name, birthday, and an 8-character password are required",
        ));
    }
    let email = if let Some(email) = input.email.filter(|x| !x.trim().is_empty()) {
        email
    } else {
        let domains: Value = duck(&ctx, reqwest::Method::GET, "/domains", None, None).await?;
        let domain = domains
            .get("hydra:member")
            .and_then(Value::as_array)
            .and_then(|items| {
                items
                    .iter()
                    .find_map(|item| item.get("domain").and_then(Value::as_str))
            })
            .unwrap_or(DEFAULT_DOMAIN);
        format!(
            "coffeebean{}@{domain}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        )
    };
    let local = email.split('@').next().unwrap_or("coffeebean");
    let mailbox_password = format!("{local}-mailbox");
    let _: Value = duck(
        &ctx,
        reqwest::Method::POST,
        "/accounts",
        Some(json!({"address": email, "password": mailbox_password})),
        None,
    )
    .await?;
    let token: Value = duck(
        &ctx,
        reqwest::Method::POST,
        "/token",
        Some(json!({"address": email, "password": mailbox_password})),
        None,
    )
    .await?;
    let mailbox_token = token
        .get("token")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::internal("DuckMail token missing"))?
        .to_owned();

    let body = json!({"user": {"first_name": input.first_name.clone(), "last_name": input.last_name.clone(), "email": email,
        "password": input.password.clone(), "password_confirmation": input.password.clone(), "terms_and_conditions": true, "birthday": input.birthday.clone()}, "client": CLIENT_ID});
    let encoded = serde_json::to_string(&body).map_err(ApiError::from)?;
    let path = format!("/api2/mobile/users?client={CLIENT_ID}");
    let mut mac = Hmac::<Sha256>::new_from_slice(HMAC_KEY.as_bytes())
        .map_err(|e| ApiError::internal(e.to_string()))?;
    mac.update(format!("{path}{encoded}").as_bytes());
    let digest = hex::encode(mac.finalize().into_bytes());
    let response = ctx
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
    let status = response.status();
    let text = response.text().await.map_err(ApiError::from)?;
    if !status.is_success() {
        return Err(ApiError::bad(format!(
            "Coffee Bean signup failed ({status}): {}",
            text.chars().take(300).collect::<String>()
        )));
    }
    let account = CoffeeBeanAccount {
        email,
        password: input.password,
        mailbox_token,
        first_name: input.first_name,
        last_name: input.last_name,
        birthday: input.birthday,
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    ctx.save_module_config("coffeebean", &account)
        .map_err(ApiError::internal)?;
    Ok(Json(
        json!({"account": public_account(&account), "message": "Account created. Use Get latest email to retrieve the verification link."}),
    ))
}

async fn status(State(ctx): axum::extract::State<Ctx>) -> ApiResult<Json<Value>> {
    let a = ctx.module_config::<CoffeeBeanAccount>("coffeebean");
    Ok(Json(if a.email.is_empty() {
        json!({"account": null, "latest_email": null})
    } else {
        json!({"account": public_account(&a), "latest_email": null})
    }))
}

fn text_from_message(v: &Value) -> String {
    v.get("text")
        .and_then(Value::as_str)
        .or_else(|| v.get("intro").and_then(Value::as_str))
        .unwrap_or_default()
        .to_owned()
}
fn find_link(v: &Value, text: &str) -> Option<String> {
    let html = v.get("html").and_then(Value::as_str).unwrap_or_default();
    let hay = format!("{html}\n{text}");
    hay.split_whitespace()
        .map(|x| x.trim_matches(|c: char| ",.;)>\"]}".contains(c)))
        .find(|x| x.contains("coffeebeanrewards.com/verify/"))
        .map(str::to_owned)
}

async fn latest_email(State(ctx): axum::extract::State<Ctx>) -> ApiResult<Json<Value>> {
    let a = ctx.module_config::<CoffeeBeanAccount>("coffeebean");
    if a.email.is_empty() {
        return Err(ApiError::bad("Create a Coffee Bean account first"));
    }
    let list: Value = duck(
        &ctx,
        reqwest::Method::GET,
        "/messages",
        None,
        Some(&a.mailbox_token),
    )
    .await?;
    let items = list
        .get("hydra:member")
        .and_then(Value::as_array)
        .ok_or_else(|| ApiError::internal("DuckMail returned no message list"))?;
    let summary = items
        .iter()
        .max_by_key(|item| {
            item.get("createdAt")
                .or_else(|| item.get("created_at"))
                .and_then(Value::as_str)
                .unwrap_or("")
        })
        .ok_or_else(|| ApiError::NotFound("No email has arrived yet".into()))?;
    let id = summary
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::internal("DuckMail message id missing"))?;
    let detail: Value = duck(
        &ctx,
        reqwest::Method::GET,
        &format!("/messages/{id}"),
        None,
        Some(&a.mailbox_token),
    )
    .await?;
    let text = text_from_message(&detail);
    Ok(Json(
        json!({"id": id, "subject": detail.get("subject").cloned().unwrap_or(Value::Null), "from": detail.get("from").cloned().unwrap_or(Value::Null), "received_at": detail.get("createdAt").or_else(|| detail.get("created_at")).cloned().unwrap_or(Value::Null), "verification_link": find_link(&detail, &text), "text": text}),
    ))
}

pub fn router() -> Router<Ctx> {
    Router::new()
        .route("/coffeebean", get(status))
        .route("/coffeebean/signup", post(signup))
        .route("/coffeebean/latest-email", get(latest_email))
}
