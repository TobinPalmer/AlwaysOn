//! DropMail keeps addresses recoverable, but unsynced mail expires with the session.
use super::*;
use std::collections::HashMap;
use tokio::sync::Mutex;

static AUTH: Mutex<()> = Mutex::const_new(());
static RESTORE: Mutex<()> = Mutex::const_new(());

#[derive(Default, Serialize, Deserialize)]
struct Auth {
    token: String,
    renew_at: i64,
}

async fn token(ctx: &Ctx) -> ApiResult<String> {
    let _guard = AUTH.lock().await;
    let auth: Auth = ctx.module_config("dropmail_auth");
    let now = chrono::Utc::now().timestamp();
    if !auth.token.is_empty() && auth.renew_at > now {
        return Ok(auth.token);
    }
    let (action, body) = if auth.token.is_empty() {
        ("generate", json!({"type":"af","lifetime":"1d"}))
    } else {
        ("renew", json!({"token":auth.token,"lifetime":"1d"}))
    };
    let data = request(
        ctx.http()
            .post(format!("https://dropmail.me/api/token/{action}"))
            .json(&body),
        "DropMail token",
    )
    .await?;
    let token = field(&data, "token")?;
    ctx.save_module_config(
        "dropmail_auth",
        &Auth {
            token: token.clone(),
            renew_at: now + 23 * 3600,
        },
    )
    .map_err(ApiError::internal)?;
    Ok(token)
}

fn field(data: &Value, name: &str) -> ApiResult<String> {
    data[name]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| ApiError::internal(format!("DropMail returned no {name}.")))
}

async fn query(ctx: &Ctx, query: &str, variables: Value) -> ApiResult<Value> {
    let mut result = request(
        ctx.http()
            .post("https://dropmail.me/api/graphql/-")
            .bearer_auth(token(ctx).await?)
            .json(&json!({"query":query,"variables":variables})),
        "DropMail",
    )
    .await?;
    if !result["data"].is_object() || result["errors"].as_array().is_some_and(|e| !e.is_empty()) {
        return Err(ApiError::internal("DropMail rejected the request. Try again later or select another provider in Settings."));
    }
    Ok(result["data"].take())
}

pub(super) async fn check(ctx: &Ctx) -> ApiResult<()> {
    let data = query(ctx, "query { domains(permanentOnly:true){id} }", json!({})).await?;
    if !data["domains"].as_array().is_some_and(|v| !v.is_empty()) {
        return Err(ApiError::bad(
            "DropMail has no available permanent domains.",
        ));
    }
    Ok(())
}

pub(super) async fn create(ctx: &Ctx, requested: Option<&str>) -> ApiResult<(String, Mailbox)> {
    if requested.is_some_and(|v| !v.trim().is_empty()) {
        return Err(ApiError::bad(
            "DropMail generates its own addresses. Clear the inbox address and try again.",
        ));
    }
    let data = query(ctx, "mutation { introduceSession(input:{permanentDomainOnly:true}) { addresses {address restoreKey} } }", json!({})).await?;
    let row = &data["introduceSession"]["addresses"][0];
    Ok((
        field(row, "address")?,
        Mailbox {
            dropmail_restore_key: field(row, "restoreKey")?,
            ..Default::default()
        },
    ))
}

pub struct Session {
    id: String,
    email: String,
    messages: std::sync::Mutex<HashMap<String, Value>>,
}

pub(super) async fn connect(ctx: &Ctx, email: &str, key: &str) -> ApiResult<Session> {
    let _guard = RESTORE.lock().await;
    let data = query(
        ctx,
        "query { sessions {id addresses {address}} }",
        json!({}),
    )
    .await?;
    let sessions = data["sessions"]
        .as_array()
        .ok_or_else(|| ApiError::internal("Missing DropMail sessions."))?;
    let active = sessions.iter().find(|s| {
        s["addresses"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|a| a["address"] == email))
    });
    let id = if let Some(s) = active {
        field(s, "id")?
    } else {
        let data = query(
            ctx,
            "mutation { introduceSession(input:{withAddress:false}) {id} }",
            json!({}),
        )
        .await?;
        let id = field(&data["introduceSession"], "id")?;
        let restored = query(
            ctx,
            "mutation($input:RestoreAddressInput!){restoreAddress(input:$input){address}}",
            json!({"input":{"sessionId":id,"mailAddress":email,"restoreKey":key}}),
        )
        .await?;
        if restored["restoreAddress"]["address"] != email {
            return Err(ApiError::internal(
                "Could not restore the saved DropMail address.",
            ));
        }
        id
    };
    Ok(Session {
        id,
        email: email.into(),
        messages: Default::default(),
    })
}

impl Session {
    pub(super) async fn list(&self, ctx: &Ctx, cursor: Option<&str>) -> ApiResult<Page> {
        let data = query(ctx, "query($id:ID!,$after:String){session(id:$id){mailsConnection(first:20,after:$after){edges{node{id toAddr fromAddr headerFrom headerSubject receivedAt text html}} pageInfo{hasNextPage endCursor}}}}",
            json!({"id":self.id,"after":cursor})).await?;
        self.parse(&data["session"]["mailsConnection"])
    }

    fn parse(&self, connection: &Value) -> ApiResult<Page> {
        let rows = connection["edges"]
            .as_array()
            .ok_or_else(|| ApiError::internal("Missing DropMail message list."))?;
        let mut messages = self.messages.lock().unwrap();
        messages.clear();
        let mut ids = Vec::new();
        for row in rows {
            let m = &row["node"];
            if m["toAddr"] != self.email {
                return Err(ApiError::internal("Unexpected DropMail recipient."));
            }
            let id = field(m, "id")?;
            let from = m["headerFrom"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| m["fromAddr"].as_str())
                .unwrap_or_default();
            messages.insert(
                id.clone(),
                json!({
                    "from": sender(from), "subject":m["headerSubject"],
                    "createdAt":m["receivedAt"], "text":m["text"], "html":m["html"]
                }),
            );
            ids.push(id);
        }
        let info = &connection["pageInfo"];
        let next = (info["hasNextPage"] == true)
            .then(|| field(info, "endCursor"))
            .transpose()?;
        Ok(Page { ids, next })
    }

    pub(super) fn detail(&self, id: &str) -> ApiResult<Value> {
        self.messages
            .lock()
            .unwrap()
            .remove(id)
            .ok_or_else(|| ApiError::internal("Missing DropMail message."))
    }
}

#[test]
fn pages_are_scoped_to_the_saved_address() {
    let session = Session {
        id: "one".into(),
        email: "a@example.test".into(),
        messages: Default::default(),
    };
    let mut data = json!({"edges":[{"node":{"id":"m","toAddr":"a@example.test","headerSubject":"Test","headerFrom":"Sender <news@example.test>","fromAddr":"bounce@example.test"}}],"pageInfo":{"hasNextPage":true,"endCursor":"next"}});
    assert_eq!(session.parse(&data).unwrap().next.as_deref(), Some("next"));
    let detail = session.detail("m").unwrap();
    assert_eq!(detail["subject"], "Test");
    assert_eq!(detail["from"]["address"], "news@example.test");
    data["edges"][0]["node"]["toAddr"] = json!("other@example.test");
    assert!(session.parse(&data).is_err());
}

#[tokio::test]
#[ignore = "creates, restores and removes one temporary DropMail address"]
async fn live_dropmail() {
    async fn remove(ctx: &Ctx, email: &str) {
        let rows = query(
            ctx,
            "query { sessions { addresses {id address} } }",
            json!({}),
        )
        .await
        .unwrap();
        let address = rows["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|s| s["addresses"].as_array().unwrap())
            .find(|a| a["address"] == email)
            .unwrap();
        let result = query(
            ctx,
            "mutation($id:ID!){deleteAddress(input:{addressId:$id})}",
            json!({"id":address["id"]}),
        )
        .await
        .unwrap();
        assert_eq!(result["deleteAddress"], true);
    }
    let fixture = crate::test_data::TestData::new();
    let ctx = fixture.open();
    check(&ctx).await.unwrap();
    let (email, mailbox) = create(&ctx, None).await.unwrap();
    let saved = serde_json::to_value(&mailbox).unwrap();
    for ctx in [ctx, fixture.open()] {
        let reopened: Mailbox = serde_json::from_value(saved.clone()).unwrap();
        let session = reopened.connect(&ctx, &email).await.unwrap();
        let result = session.list(&ctx, None, 0).await;
        remove(&ctx, &email).await;
        result.unwrap();
    }
}
