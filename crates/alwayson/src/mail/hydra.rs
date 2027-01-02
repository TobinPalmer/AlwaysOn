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

pub const DEFAULT_DOMAIN: &str = "niceground.shop";

fn public_domains(data: &Value) -> ApiResult<Vec<&str>> {
    let mut domains: Vec<_> = data["hydra:member"]
        .as_array()
        .ok_or_else(|| ApiError::internal("Invalid DuckMail domain list."))?
        .iter()
        .filter(|row| {
            row["isVerified"] == true
                && row["isPrivate"] != true
                && row["isActive"] != false
                && row["ownerId"].is_null()
        })
        .filter_map(|row| row["domain"].as_str())
        .filter(|domain| !domain.is_empty() && !domain.contains('@'))
        .collect();
    domains.sort_by_key(|domain| !domain.eq_ignore_ascii_case(DEFAULT_DOMAIN));
    if domains.is_empty() {
        return Err(ApiError::bad(
            "DuckMail has no verified public domains available. Try again later.",
        ));
    }
    Ok(domains)
}

fn address_for(domains: &[&str], requested: Option<&str>) -> ApiResult<String> {
    let Some(address) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(format!(
            "ao{}@{}",
            &uuid::Uuid::new_v4().simple().to_string()[..16],
            domains[0]
        ));
    };
    let (name, domain) = address
        .split_once('@')
        .filter(|(name, _)| name.len() >= 3 && !name.contains(char::is_whitespace))
        .ok_or_else(|| {
            ApiError::bad("Enter a new inbox address with at least three characters before @.")
        })?;
    let domain = domains
        .iter()
        .find(|d| d.eq_ignore_ascii_case(domain))
        .ok_or_else(|| {
            ApiError::bad(format!(
                "Choose a current DuckMail domain such as @{}.",
                domains[0]
            ))
        })?;
    Ok(format!("{name}@{domain}"))
}

async fn directory(ctx: &Ctx) -> ApiResult<Value> {
    request(
        ctx.http().get(format!("{}/domains", DUCK.base)),
        "DuckMail domain lookup",
    )
    .await
}

pub(super) async fn check(ctx: &Ctx) -> ApiResult<()> {
    public_domains(&directory(ctx).await?).map(|_| ())
}

pub async fn create(ctx: &Ctx, requested: Option<&str>) -> ApiResult<(String, Mailbox)> {
    let data = directory(ctx).await?;
    let address = address_for(&public_domains(&data)?, requested)?;
    // Saved accounts need future sign-in links beyond DuckMail's default 24 hours.
    register(ctx, &address, 0).await
}

async fn register(ctx: &Ctx, address: &str, expires_in: u32) -> ApiResult<(String, Mailbox)> {
    let password = uuid::Uuid::new_v4().to_string();
    let result = request(
        ctx.http()
            .post(format!("{}/accounts", DUCK.base))
            .json(&json!({"address":address,"password":password,"expiresIn":expires_in})),
        "DuckMail inbox creation",
    )
    .await?;
    let email = result["address"]
        .as_str()
        .filter(|s| s.eq_ignore_ascii_case(address))
        .ok_or_else(|| ApiError::internal("DuckMail returned an unexpected inbox address."))?;
    // Keep the password on the agent and obtain fresh tokens when reading mail.
    Ok((
        email.into(),
        Mailbox {
            mailbox_password: password,
            ..Default::default()
        },
    ))
}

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
                &format!("{} login", self.name),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_verified_public_domains_are_used() {
        let data = json!({"hydra:member":[
            {"domain":"fallback.test","isVerified":true},
            {"domain":"private.test","isVerified":true,"ownerId":"owner"},
            {"domain":"inactive.test","isVerified":true,"isActive":false},
            {"domain":"unknown.test"},
            {"domain":DEFAULT_DOMAIN,"isVerified":true}
        ]});
        let domains = public_domains(&data).unwrap();
        assert_eq!(domains, [DEFAULT_DOMAIN, "fallback.test"]);
        assert!(address_for(&domains, None)
            .unwrap()
            .ends_with(DEFAULT_DOMAIN));
        assert!(address_for(&domains[1..], None)
            .unwrap()
            .ends_with("@fallback.test"));
        assert_eq!(
            address_for(&domains, Some(" abc@FALLBACK.test ")).unwrap(),
            "abc@fallback.test"
        );
        for bad in [
            "ab@fallback.test",
            "abc@agentmail.to",
            "abc@private.test",
            "abc@@fallback.test",
        ] {
            assert!(address_for(&domains, Some(bad)).is_err());
        }
        assert!(public_domains(&json!({"hydra:member":[]})).is_err());
    }

    #[tokio::test]
    #[ignore = "creates and removes one short-lived DuckMail test inbox"]
    async fn live_duckmail() {
        let fixture = crate::test_data::TestData::new();
        let ctx = fixture.open();
        let data = directory(&ctx).await.unwrap();
        let address = address_for(&public_domains(&data).unwrap(), None).unwrap();
        let (email, mailbox) = register(&ctx, &address, 300).await.unwrap();
        let saved = serde_json::to_value(mailbox).unwrap();
        let reopened: Mailbox = serde_json::from_value(saved).unwrap();
        let super::super::Session::Hydra(session) = reopened.connect(&ctx, &email).await.unwrap()
        else {
            panic!("wrong provider")
        };
        let me = request(
            ctx.http()
                .get(format!("{}/me", DUCK.base))
                .bearer_auth(&session.token),
            "DuckMail",
        )
        .await
        .unwrap();
        assert!(me["address"].as_str().unwrap().eq_ignore_ascii_case(&email));
        let page = session.list(&ctx, None, 0).await;
        let mut url = Url::parse(DUCK.base).unwrap();
        url.path_segments_mut()
            .unwrap()
            .push("accounts")
            .push(me["id"].as_str().unwrap());
        assert!(ctx
            .http()
            .delete(url)
            .bearer_auth(&session.token)
            .send()
            .await
            .unwrap()
            .status()
            .is_success());
        page.unwrap();
    }
}
