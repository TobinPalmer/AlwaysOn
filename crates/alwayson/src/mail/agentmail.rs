use super::*;

pub const DEFAULT_DOMAIN: &str = "agentmail.to";
const AGENT: &str = "https://api.agentmail.to/v0/inboxes";

fn key(ctx: &Ctx) -> ApiResult<String> {
    std::env::var("AGENTMAIL_API_KEY").ok()
        .or_else(|| std::fs::read_to_string(ctx.paths().data.join("mail/agentmail-key")).ok())
        .map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
        .ok_or_else(|| ApiError::bad("Configure AGENTMAIL_API_KEY or mail/agentmail-key on this computer to create an inbox."))
}

fn create_body(address: Option<&str>) -> ApiResult<Value> {
    let Some(address) = address.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(json!({}));
    };
    let (username, domain) = address
        .split_once('@')
        .filter(|(u, d)| !u.is_empty() && !d.is_empty() && !d.contains('@'))
        .ok_or_else(|| ApiError::bad("Enter a valid new inbox address."))?;
    Ok(json!({"username":username,"domain":domain}))
}

pub async fn create(ctx: &Ctx, address: Option<&str>) -> ApiResult<(String, Mailbox)> {
    let body = create_body(address)?;
    let token = key(ctx)?;
    let response = send(
        ctx.http().post(AGENT).bearer_auth(&token).json(&body),
        "AgentMail",
    )
    .await?;
    if response.status() == reqwest::StatusCode::FORBIDDEN {
        // Check quota only after a refusal. Restricted keys may lack organization access.
        let org = ctx
            .http()
            .get("https://api.agentmail.to/v0/organizations")
            .bearer_auth(&token);
        if let Ok(info) = request(org, "AgentMail").await {
            if let Some(reason) = quota_error(&info) {
                return Err(ApiError::Conflict(reason));
            }
        }
    }
    let data = decode(response, "AgentMail").await?;
    created(&data, address)
}

fn quota_error(info: &Value) -> Option<String> {
    let count = info["inbox_count"].as_u64()?;
    let limit = info["inbox_limit"].as_u64()?;
    (count >= limit).then(|| format!("AgentMail inbox limit reached ({count}/{limit}). Choose an existing inbox where available or increase your AgentMail limit."))
}

pub async fn existing(ctx: &Ctx) -> ApiResult<Vec<(String, Mailbox)>> {
    let token = key(ctx)?;
    let mut rows = Vec::new();
    let mut cursor = None::<String>;
    for _ in 0..100 {
        let mut r = ctx
            .http()
            .get(AGENT)
            .bearer_auth(&token)
            .query(&[("limit", 100)]);
        if let Some(page) = &cursor {
            r = r.query(&[("page_token", page)]);
        }
        let data = request(r, "AgentMail").await?;
        for item in data["inboxes"]
            .as_array()
            .ok_or_else(|| ApiError::internal("Missing AgentMail inbox list."))?
        {
            rows.push(created(item, None)?);
        }
        cursor = data["next_page_token"]
            .as_str()
            .filter(|v| !v.is_empty())
            .map(str::to_owned);
        if cursor.is_none() {
            return Ok(rows);
        }
    }
    Err(ApiError::internal("Too many AgentMail inbox pages."))
}

fn created(data: &Value, address: Option<&str>) -> ApiResult<(String, Mailbox)> {
    let id = data["inbox_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::internal("AgentMail returned no inbox ID."))?;
    let email = data["email"].as_str().unwrap_or(id);
    if !email.contains('@')
        || address
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some_and(|s| !s.eq_ignore_ascii_case(email))
    {
        return Err(ApiError::internal(
            "AgentMail returned an unexpected inbox address.",
        ));
    }
    Ok((
        email.into(),
        Mailbox {
            agentmail_id: id.into(),
            ..Default::default()
        },
    ))
}

fn agent_url(inbox: &str, message: Option<&str>) -> Url {
    let mut url = Url::parse(AGENT).unwrap();
    {
        let mut segments = url.path_segments_mut().unwrap();
        segments.push(inbox).push("messages");
        if let Some(id) = message {
            segments.push(id);
        }
    }
    url
}

fn normalize(mut data: Value) -> Value {
    let sender = data["from"].as_str().unwrap_or("").trim();
    let (name, address) = sender
        .strip_suffix('>')
        .and_then(|s| s.rsplit_once('<'))
        .unwrap_or(("", sender));
    data["from"] = json!({"name": name.trim().trim_matches('"'), "address":address.trim()});
    data["createdAt"] = data["timestamp"].take();
    data["intro"] = data["preview"].take();
    data
}

pub struct Session {
    id: String,
    key: String,
}

impl Session {
    pub(super) fn connect(ctx: &Ctx, id: &str) -> ApiResult<Self> {
        Ok(Self {
            id: id.to_owned(),
            key: key(ctx)?,
        })
    }
    pub(super) async fn list(&self, ctx: &Ctx, cursor: Option<&str>) -> ApiResult<Page> {
        let mut r = ctx
            .http()
            .get(agent_url(&self.id, None))
            .bearer_auth(&self.key);
        if let Some(token) = cursor {
            r = r.query(&[("page_token", token)]);
        }
        let data = request(r, "AgentMail").await?;
        parse_page(&data)
    }

    pub(super) async fn detail(&self, ctx: &Ctx, message: &str) -> ApiResult<Value> {
        let r = ctx
            .http()
            .get(agent_url(&self.id, Some(message)))
            .bearer_auth(&self.key);
        let data = request(r, "AgentMail").await?;
        if data["message_id"] != message || data["inbox_id"] != self.id.as_str() {
            return Err(ApiError::internal("Unexpected AgentMail message identity."));
        }
        Ok(normalize(data))
    }
}

fn parse_page(data: &Value) -> ApiResult<Page> {
    let ids = message_ids(&data["messages"], "message_id")?;
    let next = data["next_page_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    Ok(Page { ids, next })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quota_requires_confirmed_counts() {
        assert!(quota_error(&json!({"inbox_count":3,"inbox_limit":3}))
            .unwrap()
            .contains("3/3"));
        assert!(quota_error(&json!({"inbox_count":2,"inbox_limit":3})).is_none());
        assert!(quota_error(&json!({"inbox_count":3})).is_none());
    }

    #[test]
    fn provision_and_reopen() {
        assert_eq!(create_body(None).unwrap(), json!({}));
        assert_eq!(
            create_body(Some("demo@agentmail.to")).unwrap(),
            json!({"username":"demo","domain":"agentmail.to"})
        );
        let data = json!({"inbox_id":"stable-id","email":"demo@agentmail.to"});
        let (address, mailbox) = created(&data, None).unwrap();
        assert_eq!(address, "demo@agentmail.to");
        assert!(created(&data, Some("other@agentmail.to")).is_err());
        let saved = serde_json::to_value(mailbox).unwrap();
        assert_eq!(saved, json!({"agentmail_id":"stable-id"}));
        let restored: Mailbox = serde_json::from_value(saved).unwrap();
        assert!(restored.configured());
        assert_eq!(restored.agentmail_id, "stable-id");
    }

    #[test]
    fn pagination_and_message_paths() {
        let data =
            json!({"messages":[{"message_id":"<a/b?#@example.org>"}],"next_page_token":"token+"});
        let page = parse_page(&data).unwrap();
        assert_eq!(page.next.as_deref(), Some("token+"));
        let url = agent_url("box@agentmail.to", Some(&page.ids[0]));
        assert_eq!(url.as_str(),"https://api.agentmail.to/v0/inboxes/box@agentmail.to/messages/%3Ca%2Fb%3F%23@example.org%3E");
    }
    #[test]
    fn sender_and_timestamp_match_archive() {
        let v = normalize(
            json!({"from":"Sender <demo@example.org>","timestamp":"2027-01-01T00:00:00Z","html":"<p>hello</p>"}),
        );
        assert_eq!(
            v["from"],
            json!({"address":"demo@example.org","name":"Sender"})
        );
        assert_eq!(v["createdAt"], "2027-01-01T00:00:00Z");
        assert_eq!(v["html"], "<p>hello</p>");
        assert_eq!(
            normalize(json!({"from":"demo@example.org"}))["from"]["address"],
            "demo@example.org"
        );
    }
}
