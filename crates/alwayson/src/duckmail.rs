use ao_core::{ApiError, ApiResult, Ctx};
use serde_json::{json, Value};
const DUCKMAIL: &str = "https://api.duckmail.sbs";
pub const DEFAULT_DOMAIN: &str = "niceground.shop";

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
pub async fn available_domains(ctx: &Ctx, preferred: &str) -> Vec<String> {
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
pub struct Mailbox {
    pub password: String,
    pub token: String,
}

pub async fn create_mailbox(ctx: &Ctx, email: &str) -> ApiResult<Mailbox> {
    let pass = uuid::Uuid::new_v4().to_string();
    duck::<Value>(
        ctx,
        reqwest::Method::POST,
        "/accounts",
        Some(json!({"address":email,"password":pass})),
        None,
    )
    .await?;
    let token = login(ctx, email, &pass).await?;
    Ok(Mailbox {
        password: pass,
        token,
    })
}

pub async fn login(ctx: &Ctx, email: &str, pass: &str) -> ApiResult<String> {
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

pub async fn generate(ctx: &Ctx, prefix: &str) -> ApiResult<(String, Mailbox)> {
    for domain in available_domains(ctx, DEFAULT_DOMAIN).await {
        let address = format!(
            "{}{}@{}",
            prefix,
            &uuid::Uuid::new_v4().simple().to_string()[..12],
            domain
        );
        if let Ok(mailbox) = create_mailbox(ctx, &address).await {
            return Ok((address, mailbox));
        }
    }
    Err(ApiError::internal(
        "DuckMail could not create an inbox. Enter an email or try again.",
    ))
}
