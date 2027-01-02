//! Password/token mail APIs with JSON-LD pagination. Hosts are fixed by the agent.
use super::*;

#[derive(Clone, Copy)]
pub(super) struct Provider {
    name: &'static str,
    base: &'static str,
}

pub(super) const DUCK: Provider = Provider {
    name: "DuckMail",
    base: "https://api.duckmail.sbs",
};

pub struct Session {
    provider: Provider,
    token: String,
}

impl Provider {
    pub(super) async fn connect(
        self,
        ctx: &Ctx,
        email: &str,
        mailbox: &Mailbox,
    ) -> ApiResult<Session> {
        let token = if !mailbox.mailbox_token.is_empty() {
            mailbox.mailbox_token.clone()
        } else {
            if mailbox.mailbox_password.is_empty() {
                return Err(ApiError::bad("No saved mailbox."));
            }
            let data = request(
                ctx.http()
                    .post(format!("{}/token", self.base))
                    .json(&json!({"address":email,"password":mailbox.mailbox_password})),
                self.name,
            )
            .await?;
            data["token"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| ApiError::internal(format!("{} returned no token.", self.name)))?
                .to_owned()
        };
        Ok(Session {
            provider: self,
            token,
        })
    }
}

impl Session {
    fn messages(&self, ctx: &Ctx, id: Option<&str>) -> RequestBuilder {
        let mut url = Url::parse(self.provider.base).unwrap();
        url.path_segments_mut().unwrap().push("messages");
        if let Some(id) = id {
            url.path_segments_mut().unwrap().push(id);
        }
        ctx.http().get(url).bearer_auth(&self.token)
    }
    pub(super) async fn list(
        &self,
        ctx: &Ctx,
        cursor: Option<&str>,
        seen: usize,
    ) -> ApiResult<Page> {
        let page = cursor.and_then(|s| s.parse().ok()).unwrap_or(1);
        let r = self.messages(ctx, None).query(&[("page", page)]);
        parse_page(&request(r, self.provider.name).await?, page, seen)
    }
    pub(super) async fn detail(&self, ctx: &Ctx, message: &str) -> ApiResult<Value> {
        request(self.messages(ctx, Some(message)), self.provider.name).await
    }
}

fn parse_page(data: &Value, page: usize, seen: usize) -> ApiResult<Page> {
    let ids = message_ids(&data["hydra:member"], "id")?;
    let next = (data["hydra:view"]["hydra:next"].is_string()
        || data["hydra:totalItems"]
            .as_u64()
            .is_some_and(|n| n > (seen + ids.len()) as u64))
    .then(|| (page + 1).to_string());
    Ok(Page { ids, next })
}

#[test]
fn pagination() {
    let old = json!({"hydra:member":[{"id":"abc"}],"hydra:totalItems":2});
    assert_eq!(parse_page(&old, 1, 0).unwrap().next.as_deref(), Some("2"));
    assert_eq!(parse_page(&old, 2, 1).unwrap().next, None);
}

/// Read-only availability check. Never creates an address or sends saved credentials.
#[tokio::test]
#[ignore = "queries the live Mail.tm domain directory"]
async fn mail_tm_domains() {
    let response = reqwest::Client::new()
        .get("https://api.mail.tm/domains")
        .header("Accept", "application/ld+json")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    println!(
        "RateLimit-Policy: {:?}",
        response.headers().get("ratelimit-policy")
    );
    let data: Value = response.json().await.unwrap();
    let public = data["hydra:member"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| {
            row["isActive"] == true
                && row["isPrivate"] == false
                && row["domain"].as_str().is_some_and(|v| !v.is_empty())
        })
        .count();
    println!("Mail.tm active public domains: {public}");
    assert!(public > 0, "Mail.tm has no available public signup domain");
}
