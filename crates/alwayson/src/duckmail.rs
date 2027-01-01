use ao_core::{ApiError, ApiResult, Ctx};
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::time::Duration;

const DUCKMAIL: &str = "https://api.duckmail.sbs";
pub const DEFAULT_DOMAIN: &str = "niceground.shop";

async fn duck(ctx: &Ctx, path: &str, body: Option<Value>) -> ApiResult<Value> {
    let url = format!("{DUCKMAIL}/{path}");
    let request = match body {
        Some(data) => ctx.http().post(url).json(&data),
        None => ctx.http().get(url),
    };
    let res = request
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| {
            let reason = if e.is_timeout() {
                "timed out reaching"
            } else {
                "couldn’t reach"
            };
            ApiError::internal(format!(
                "The agent {reason} DuckMail. Try later or enter your own email."
            ))
        })?;
    let status = res.status();
    if !status.is_success() {
        return Err(request_error(path, status));
    }
    res.json().await.map_err(|_| {
        ApiError::internal(format!(
            "DuckMail returned an invalid response for /{path}."
        ))
    })
}

fn request_error(path: &str, status: StatusCode) -> ApiError {
    match (path, status) {
        ("accounts", StatusCode::CONFLICT | StatusCode::UNPROCESSABLE_ENTITY) => {
            ApiError::Conflict("DuckMail rejected the address. Try another email.".into())
        }
        (_, StatusCode::TOO_MANY_REQUESTS) => ApiError::internal(
            "DuckMail is rate limiting requests. Try later or enter your own email.",
        ),
        _ => ApiError::internal(format!(
            "DuckMail /{path} failed (HTTP {}). Try later or enter your own email.",
            status.as_u16()
        )),
    }
}

fn public_domains(data: &Value, preferred: &str) -> ApiResult<Vec<String>> {
    let mut domains = Vec::new();
    for row in data["hydra:member"]
        .as_array()
        .ok_or_else(|| ApiError::internal("DuckMail returned an invalid domain list."))?
    {
        if !row["ownerId"].is_null()
            || row["isVerified"] == false
            || row["isActive"] == false
            || row["isPrivate"] == true
        {
            continue;
        }
        if let Some(name) = row["domain"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !domains.iter().any(|d| d == name) {
                domains.push(name.to_owned());
            }
        }
    }
    if domains.is_empty() {
        return Err(ApiError::internal(
            "DuckMail has no public domains available. Enter your own email or try later.",
        ));
    }
    domains.sort_by_key(|d| d != preferred);
    Ok(domains)
}

pub async fn available_domains(ctx: &Ctx, preferred: &str) -> ApiResult<Vec<String>> {
    public_domains(&duck(ctx, "domains", None).await?, preferred)
}

pub struct Mailbox {
    pub password: String,
    pub token: String,
}

pub async fn create_mailbox(ctx: &Ctx, email: &str) -> ApiResult<Mailbox> {
    register(ctx, email, false).await
}

fn registration(email: &str, password: &str, persistent: bool) -> Value {
    let mut body = json!({"address":email,"password":password});
    if persistent {
        // DuckMail otherwise deletes the inbox after 24 hours.
        body["expiresIn"] = json!(0);
    }
    body
}

async fn register(ctx: &Ctx, email: &str, persistent: bool) -> ApiResult<Mailbox> {
    let password = uuid::Uuid::new_v4().to_string();
    duck(
        ctx,
        "accounts",
        Some(registration(email, &password, persistent)),
    )
    .await?;
    let token = login(ctx, email, &password).await?;
    Ok(Mailbox { password, token })
}

pub async fn login(ctx: &Ctx, email: &str, pass: &str) -> ApiResult<String> {
    let token = duck(ctx, "token", Some(json!({"address":email,"password":pass}))).await?;
    Ok(token["token"]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or_else(|| ApiError::internal("DuckMail token missing"))?
        .into())
}

pub async fn generate(ctx: &Ctx, prefix: &str) -> ApiResult<(String, Mailbox)> {
    for domain in available_domains(ctx, DEFAULT_DOMAIN).await? {
        let address = format!(
            "{}{}@{}",
            prefix,
            &uuid::Uuid::new_v4().simple().to_string()[..12],
            domain
        );
        match register(ctx, &address, true).await {
            Ok(mailbox) => return Ok((address, mailbox)),
            Err(ApiError::Conflict(_)) => continue,
            Err(error) => return Err(error),
        }
    }
    Err(ApiError::bad(
        "DuckMail rejected the available addresses. Enter your own email or try later.",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_use_current_public_domains() {
        let data = json!({"hydra:member":[{"domain":"a.test"},{"domain":"b.test","isVerified":true},{"domain":"a.test"},{"domain":"private.test","ownerId":"abc"},{"domain":"pending.test","isVerified":false}]});
        assert_eq!(
            public_domains(&data, "old.test").unwrap(),
            ["a.test", "b.test"]
        );
        assert_eq!(
            public_domains(&data, "b.test").unwrap(),
            ["b.test", "a.test"]
        );
        assert!(public_domains(&json!({"hydra:member":[]}), "old.test").is_err());
    }

    #[test]
    fn only_address_rejections_allow_another_registration() {
        assert!(matches!(
            request_error("accounts", StatusCode::CONFLICT),
            ApiError::Conflict(_)
        ));
        for (path, status) in [
            ("token", StatusCode::CONFLICT),
            ("accounts", StatusCode::TOO_MANY_REQUESTS),
            ("accounts", StatusCode::BAD_GATEWAY),
        ] {
            assert!(matches!(request_error(path, status), ApiError::Internal(_)));
        }
    }

    #[test]
    fn saved_inboxes_request_no_expiration() {
        assert_eq!(registration("a", "p", true)["expiresIn"], 0);
        assert!(registration("a", "p", false).get("expiresIn").is_none());
    }
}
