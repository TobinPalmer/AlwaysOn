//! Mailbox provisioning and provider-specific wire formats. Only saved mailbox
//! metadata selects the provider, never an email address supplied by the phone.
use ao_core::{ApiError, ApiResult, Ctx};
use reqwest::{RequestBuilder, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

mod agentmail;
mod dropmail;
mod hydra;
mod settings;
pub use settings::{create, domain, routes, suggestion};

pub use agentmail::existing as existing_agentmail;
pub use hydra::DEFAULT_DOMAIN;

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Mailbox {
    #[serde(skip_serializing_if = "String::is_empty")]
    agentmail_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    dropmail_restore_key: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    mailbox_token: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    mailbox_password: String,
}

async fn request(r: RequestBuilder, provider: &str) -> ApiResult<Value> {
    decode(send(r, provider).await?, provider).await
}

async fn send(r: RequestBuilder, provider: &str) -> ApiResult<reqwest::Response> {
    r.timeout(Duration::from_secs(12))
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|err| {
            let reason = if err.is_timeout() {
                "timed out after 12 seconds"
            } else if err.is_connect() {
                "couldn’t connect"
            } else {
                "request failed"
            };
            ApiError::internal(format!("{provider} {reason}."))
        })
}

async fn decode(response: reqwest::Response, provider: &str) -> ApiResult<Value> {
    let status = response.status();
    if !status.is_success() {
        let reason = match status.as_u16() {
            401 => "Check the mailbox API credentials.",
            403 => "Access denied. Check the mailbox permissions and domain.",
            409 => "This inbox address is already taken.",
            429 => "Rate limit reached. Try again later.",
            400 | 422 => "Check the address and available inbox quota.",
            _ => "Mailbox request failed.",
        };
        return Err(ApiError::internal(format!(
            "{provider} HTTP {}. {reason}",
            status.as_u16()
        )));
    }
    response
        .json()
        .await
        .map_err(|_| ApiError::internal(format!("Invalid {provider} response.")))
}

pub enum Session {
    Agent(agentmail::Session),
    Drop(dropmail::Session),
    Hydra(hydra::Session),
}

impl Mailbox {
    pub fn legacy(token: String) -> Self {
        Self {
            mailbox_token: token,
            ..Default::default()
        }
    }
    pub fn configured(&self) -> bool {
        !self.dropmail_restore_key.is_empty()
            || !self.agentmail_id.is_empty()
            || !self.mailbox_password.is_empty()
            || !self.mailbox_token.is_empty()
    }
    pub async fn connect(&self, ctx: &Ctx, email: &str) -> ApiResult<Session> {
        if !self.dropmail_restore_key.is_empty() {
            return dropmail::connect(ctx, email, &self.dropmail_restore_key)
                .await
                .map(Session::Drop);
        }
        if !self.agentmail_id.is_empty() {
            return agentmail::Session::connect(ctx, &self.agentmail_id).map(Session::Agent);
        }
        hydra::DUCK
            .connect(ctx, email, self)
            .await
            .map(Session::Hydra)
    }
}

pub struct Page {
    pub ids: Vec<String>,
    pub next: Option<String>,
}

fn sender(raw: &str) -> Value {
    let sender = raw.trim();
    let (name, address) = sender
        .strip_suffix('>')
        .and_then(|s| s.rsplit_once('<'))
        .unwrap_or(("", sender));
    json!({"name": name.trim().trim_matches('"'), "address":address.trim()})
}

fn message_ids(rows: &Value, field: &str) -> ApiResult<Vec<String>> {
    rows.as_array()
        .ok_or_else(|| ApiError::internal("Missing message list"))?
        .iter()
        .map(|row| {
            row[field]
                .as_str()
                .filter(|v| !v.is_empty() && *v != "." && *v != "..")
                .map(str::to_owned)
                .ok_or_else(|| ApiError::internal("Invalid message ID"))
        })
        .collect()
}

impl Session {
    pub async fn list(&self, ctx: &Ctx, cursor: Option<&str>, seen: usize) -> ApiResult<Page> {
        match self {
            Self::Drop(s) => s.list(ctx, cursor).await,
            Self::Agent(s) => s.list(ctx, cursor).await,
            Self::Hydra(s) => s.list(ctx, cursor, seen).await,
        }
    }
    pub async fn detail(&self, ctx: &Ctx, message: &str) -> ApiResult<Value> {
        match self {
            Self::Drop(s) => s.detail(message),
            Self::Agent(s) => s.detail(ctx, message).await,
            Self::Hydra(s) => s.detail(ctx, message).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_credentials_remain_provider_specific() {
        for raw in [
            json!({"mailbox_token":"old"}),
            json!({"mailbox_password":"old"}),
        ] {
            let mailbox: Mailbox = serde_json::from_value(raw.clone()).unwrap();
            assert!(mailbox.configured());
            assert!(mailbox.agentmail_id.is_empty());
            assert_eq!(serde_json::to_value(mailbox).unwrap(), raw);
        }
        assert!(!Mailbox::default().configured());
    }
}
