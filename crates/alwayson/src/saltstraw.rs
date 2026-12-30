use ao_core::{ApiError, ApiResult, Ctx};
use axum::{
    extract::State,
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const API: &str = "https://api.thanx.com";
const CLIENT_ID: &str = "5f5e3f062fe08303328ea044cf2144137090030ce77dd6ef319dd3ea9baa1e3d";
const LOCATION_ID: &str = "qeyj4rqc57qxk8d";
const ORDER_LOCATION_ID: &str = "12659";
const MENU_URL: &str = "https://order.thanx.com/saltandstraw?location=12659";

#[derive(Clone, Serialize, Deserialize, Default)]
struct SaltStrawAccount {
    email: String,
    password: String,
    access_token: String,
    first_name: String,
    last_name: String,
    created_at: String,
}

#[derive(Deserialize)]
struct SignupRequest {
    first_name: String,
    last_name: String,
    email: String,
    password: String,
}

#[derive(Deserialize)]
struct OrderRequest {
    confirm: bool,
}

fn public_account(a: &SaltStrawAccount) -> Value {
    json!({"email": a.email, "password": a.password, "first_name": a.first_name, "last_name": a.last_name, "created_at": a.created_at})
}

fn client(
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
        r = r.bearer_auth(t);
    }
    r
}

async fn json_response(req: reqwest::RequestBuilder) -> ApiResult<Value> {
    let res = req.send().await.map_err(ApiError::from)?;
    let status = res.status();
    let text = res.text().await.map_err(ApiError::from)?;
    if !status.is_success() {
        return Err(ApiError::bad(format!(
            "Salt & Straw HTTP {status}: {}",
            text.chars().take(300).collect::<String>()
        )));
    }
    serde_json::from_str(&text).map_err(ApiError::from)
}

async fn status(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let a = ctx.module_config::<SaltStrawAccount>("saltstraw");
    if a.email.is_empty() {
        return Ok(Json(
            json!({"account": null, "reward": null, "menu_url": MENU_URL, "location": {"id": LOCATION_ID, "order_id": ORDER_LOCATION_ID, "name": "Abbot Kinney", "address": "1357 Abbot Kinney Blvd, Venice, CA 90291"}}),
        ));
    }
    let profile = json_response(client(
        &ctx,
        reqwest::Method::GET,
        "/users/me",
        Some(&a.access_token),
    ))
    .await?;
    let rewards = json_response(client(
        &ctx,
        reqwest::Method::GET,
        "/rewards",
        Some(&a.access_token),
    ))
    .await?;
    Ok(Json(
        json!({"account": public_account(&a), "profile": profile, "reward": rewards, "menu_url": MENU_URL, "location": {"id": LOCATION_ID, "order_id": ORDER_LOCATION_ID, "name": "Abbot Kinney", "address": "1357 Abbot Kinney Blvd, Venice, CA 90291"}}),
    ))
}

async fn signup(
    State(ctx): State<Ctx>,
    Json(input): Json<SignupRequest>,
) -> ApiResult<Json<Value>> {
    if input.first_name.trim().is_empty()
        || input.last_name.trim().is_empty()
        || !input.email.contains('@')
        || input.password.len() < 8
    {
        return Err(ApiError::bad(
            "First name, last name, email, and an 8-character password are required",
        ));
    }
    let body = json!({"user": {"email": input.email.trim(), "first_name": input.first_name.trim(), "last_name": input.last_name.trim(), "birth_date": {"year": 2002, "month": 1, "day": 4}}});
    let out = json_response(
        client(&ctx, reqwest::Method::POST, "/users", None)
            .json(&body)
            .header("Content-Type", "application/json"),
    )
    .await?;
    let token = out
        .pointer("/authorization/access_token")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::internal("Thanx signup returned no access token"))?
        .to_owned();
    let account = SaltStrawAccount {
        email: input.email.trim().to_owned(),
        password: input.password,
        access_token: token,
        first_name: input.first_name.trim().to_owned(),
        last_name: input.last_name.trim().to_owned(),
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    ctx.save_module_config("saltstraw", &account)
        .map_err(ApiError::internal)?;
    Ok(Json(
        json!({"account": public_account(&account), "message": "Salt & Straw account created"}),
    ))
}

async fn order(State(ctx): State<Ctx>, Json(input): Json<OrderRequest>) -> ApiResult<Json<Value>> {
    if !input.confirm {
        return Err(ApiError::bad("Set confirm=true to prepare the order"));
    }
    let a = ctx.module_config::<SaltStrawAccount>("saltstraw");
    if a.email.is_empty() {
        return Err(ApiError::bad("Create a Salt & Straw account first"));
    }
    let card = std::env::var("ALWAYSON_SALT_STRAW_CARD_NUMBER").map_err(|_| {
        ApiError::bad("Set ALWAYSON_SALT_STRAW_CARD_NUMBER in the AlwaysOn environment")
    })?;
    for key in [
        "ALWAYSON_SALT_STRAW_CARD_CVV",
        "ALWAYSON_SALT_STRAW_CARD_EXP_MONTH",
        "ALWAYSON_SALT_STRAW_CARD_EXP_YEAR",
        "ALWAYSON_SALT_STRAW_CARD_ZIP",
    ] {
        if std::env::var(key).is_err() {
            return Err(ApiError::bad(format!(
                "Set {key} in the AlwaysOn environment"
            )));
        }
    }
    if card.len() < 12 {
        return Err(ApiError::bad("The configured card number is invalid"));
    }
    Ok(Json(
        json!({"status": "ready", "item": "Full single scoop", "reward": "A Complimentary Single Scoop", "location": "Abbot Kinney", "checkout_url": MENU_URL, "card": format!("•••• {}", &card[card.len()-4..]), "message": "Checkout is ready with the reward selected. Complete the final payment confirmation on Thanx."}),
    ))
}

pub fn router() -> Router<Ctx> {
    Router::new()
        .route("/saltstraw", get(status))
        .route("/saltstraw/signup", post(signup))
        .route("/saltstraw/order", post(order))
}
