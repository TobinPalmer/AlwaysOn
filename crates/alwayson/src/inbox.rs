use ao_core::{ApiError, ApiResult, Ctx};
use axum::Json;
use futures::{stream, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, path::Path};

#[derive(Deserialize, Default)]
pub struct MailQuery {
    pub email: Option<String>,
    pub id: Option<String>,
}

fn key(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

pub(crate) fn verification_url(raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw).ok()?;
    (url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && matches!(
            url.host_str(),
            Some("coffeebeanrewards.com" | "www.coffeebeanrewards.com")
        )
        && url
            .path()
            .strip_prefix("/verify/")
            .is_some_and(|token| !token.trim_matches('/').is_empty()))
    .then(|| url.into())
}

fn message(id: &str, email: &str, v: &Value) -> Value {
    let html = match &v["html"] {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    };
    let text = v["text"]
        .as_str()
        .filter(|t| !t.is_empty())
        .or_else(|| v["intro"].as_str())
        .unwrap_or_default();
    let link = format!("{html}\n{text}")
        .split(|c: char| c.is_whitespace() || "<>\\\"'".contains(c))
        .filter(|part| part.starts_with("https://"))
        .find_map(|part| {
            verification_url(&part.trim_end_matches(['.', ',', ')']).replace("&amp;", "&"))
        });
    json!({"id":id,"account_email":email,"subject":v["subject"],"from":v["from"],
       "received_at":v.get("createdAt").or_else(||v.get("created_at")),
       "text":text,"html":html,"verification_link":link})
}

fn read(dir: &Path, id: &str) -> Option<Value> {
    let bytes = std::fs::read(dir.join(key(id))).ok()?;
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    (v["id"] == id).then_some(v)
}

fn list(dir: &Path) -> ApiResult<Vec<Value>> {
    let mut rows = Vec::new();
    for file in std::fs::read_dir(dir)
        .map_err(ApiError::internal)?
        .flatten()
    {
        if file.path().extension().is_some() {
            continue;
        }
        let Ok(bytes) = std::fs::read(file.path()) else {
            continue;
        };
        let Ok(mut v) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if let Some(obj) = v.as_object_mut() {
            obj.remove("html");
            obj.remove("text");
            rows.push(v);
        }
    }
    rows.sort_by_cached_key(|row| {
        let date = row["received_at"].as_str().unwrap_or_default();
        let ts = chrono::DateTime::parse_from_rfc3339(date)
            .ok()
            .map(|t| t.timestamp_millis());
        std::cmp::Reverse((
            ts,
            date.to_owned(),
            row["id"].as_str().unwrap_or_default().to_owned(),
        ))
    });
    Ok(rows)
}

async fn sync(
    ctx: &Ctx,
    dir: &Path,
    email: &str,
    mailbox: &crate::mail::Mailbox,
) -> ApiResult<bool> {
    let session = mailbox.connect(ctx, email).await?;
    let session = &session;
    let mut seen = HashSet::new();
    let mut cursor: Option<String> = None;
    let mut complete = true;
    loop {
        let previous = seen.len();
        let page = session.list(ctx, cursor.as_deref(), previous).await?;
        let ids = page
            .ids
            .into_iter()
            .filter(|id| seen.insert(id.clone()) && read(dir, id).is_none())
            .collect::<Vec<_>>();
        let mut results = stream::iter(ids)
            .map(|id| async move {
                let detail = session.detail(ctx, &id).await?;
                let file = dir.join(key(&id));
                let tmp = file.with_extension(uuid::Uuid::new_v4().to_string());
                std::fs::write(&tmp, serde_json::to_vec(&message(&id, email, &detail))?)
                    .map_err(ApiError::internal)?;
                std::fs::rename(tmp, file).map_err(ApiError::internal)?;
                Ok::<_, ApiError>(())
            })
            .buffer_unordered(4);
        while let Some(result) = results.next().await {
            complete &= result.is_ok();
        }
        if page.next.is_none() {
            return Ok(complete);
        }
        if previous == seen.len() {
            return Ok(false);
        }
        cursor = page.next;
    }
}

fn archive_dir(ctx: &Ctx, service: &str, email: &str) -> std::path::PathBuf {
    ctx.paths().sub("inbox").join(service).join(key(email))
}

#[cfg(test)]
pub fn seed_message(ctx: &Ctx, service: &str, email: &str, id: &str, data: &Value) {
    let dir = archive_dir(ctx, service, email);
    std::fs::create_dir_all(&dir).unwrap();
    let row = message(id, email, data);
    std::fs::write(dir.join(key(id)), serde_json::to_vec(&row).unwrap()).unwrap();
}

pub async fn inbox(
    ctx: &Ctx,
    service: &str,
    email: &str,
    mailbox: &crate::mail::Mailbox,
    id: Option<&str>,
    latest: bool,
) -> ApiResult<Json<Value>> {
    let dir = archive_dir(ctx, service, email);
    std::fs::create_dir_all(&dir).map_err(ApiError::internal)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
            .map_err(ApiError::internal)?;
    }
    let detail = |id: &str| {
        read(&dir, id)
            .map(Json)
            .ok_or_else(|| ApiError::NotFound("Message unavailable".into()))
    };
    if let Some(id) = id {
        return detail(id);
    }
    let complete = mailbox.configured() && sync(ctx, &dir, email, mailbox).await.unwrap_or(false);
    let mut rows = list(&dir)?;
    if latest {
        let id = rows
            .first()
            .and_then(|m| m["id"].as_str())
            .ok_or_else(|| ApiError::NotFound("No email has arrived yet".into()))?;
        return detail(id);
    }
    // Pin just one trusted link from this mailbox. A newer unrelated email
    // must not hide it. Never follow verification links on the agent.
    let mut verification = None;
    for row in &mut rows {
        let link = row["verification_link"].take();
        row.as_object_mut().unwrap().remove("verification_link");
        if service == "coffeebean" && verification.is_none() {
            if let Some(url) = link.as_str().and_then(verification_url) {
                verification =
                    Some(json!({"id":row["id"], "href":url, "received_at":row["received_at"]}));
            }
        }
    }
    Ok(Json(
        json!({"messages":rows, "complete":complete, "verification":verification}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn saved_messages_survive_restart_and_stay_separate() {
        let fixture = crate::test_data::TestData::new();
        let writer = fixture.open();
        for (id, date) in [
            ("old", "2026-01-01"),
            ("new", "2026-02-01"),
            ("new", "2026-02-01"),
        ] {
            seed_message(
                &writer,
                "coffeebean",
                "a",
                id,
                &json!({"createdAt":date,"html":"<b>Saved</b>"}),
            );
        }
        let ctx = fixture.open();
        let Json(data) = inbox(&ctx, "coffeebean", "a", &Default::default(), None, false)
            .await
            .unwrap();
        let rows = data["messages"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["id"], "new");
        assert!(rows[0].get("html").is_none());
        let Json(body) = inbox(
            &ctx,
            "coffeebean",
            "a",
            &Default::default(),
            Some("old"),
            false,
        )
        .await
        .unwrap();
        assert_eq!(body["html"], "<b>Saved</b>");
        assert!(inbox(
            &ctx,
            "saltstraw",
            "a",
            &Default::default(),
            Some("old"),
            false
        )
        .await
        .is_err());
        assert!(inbox(
            &ctx,
            "coffeebean",
            "b",
            &Default::default(),
            Some("old"),
            false
        )
        .await
        .is_err());
    }

    #[tokio::test]
    async fn pins_only_the_newest_trusted_link_across_offset_dates() {
        let fixture = crate::test_data::TestData::new();
        let writer = fixture.open();
        for (id, date, href) in [
            ("news", "2027-01-02T01:00:00Z", "https://example.com/"),
            (
                "fake",
                "2027-01-01T08:00:00Z",
                "https://coffeebeanrewards.com.evil.org/verify/fake",
            ),
            (
                "old",
                "2027-01-01T04:00:00Z",
                "https://coffeebeanrewards.com/verify/old",
            ),
            (
                "new",
                "2026-12-31T23:59:00-08:00",
                "https://www.coffeebeanrewards.com/verify/new?a=1&amp;b=2",
            ),
        ] {
            seed_message(
                &writer,
                "coffeebean",
                "a",
                id,
                &json!({"createdAt":date,"text":href}),
            );
        }
        let ctx = fixture.open();
        let Json(data) = inbox(&ctx, "coffeebean", "a", &Default::default(), None, false)
            .await
            .unwrap();
        assert_eq!(data["messages"][0]["id"], "news");
        assert_eq!(data["verification"]["id"], "new");
        assert_eq!(
            data["verification"]["href"],
            "https://www.coffeebeanrewards.com/verify/new?a=1&b=2"
        );
        assert!(data["messages"][2].get("verification_link").is_none());
        assert!(verification_url("https://coffeebeanrewards.com/verify/../away").is_none());
        assert!(verification_url("https://coffeebeanrewards.com/verify/").is_none());
    }

    #[test]
    fn handles_multipart_and_plain_text() {
        let m = message(
            "id",
            "test",
            &json!({"html":["<p>Hello</p>","<a href=\"https://coffeebeanrewards.com/verify/example\">Verify</a>"],"intro":"Hello"}),
        );
        assert_eq!(
            m["verification_link"],
            "https://coffeebeanrewards.com/verify/example"
        );
        assert_eq!(m["text"], "Hello");
        assert!(m["html"].as_str().unwrap().contains("Verify"));
        assert_eq!(message("id", "test", &json!({"text":"plain"}))["html"], "");
    }
}

#[tokio::test]
#[ignore = "syncs configured mailboxes"]
async fn sync_saved_mailboxes() {
    let ctx = Ctx::new(ao_core::paths::Paths::discover());
    for service in ["coffeebean", "saltstraw"] {
        let config: Value = ctx.module_config(service);
        for a in config["accounts"].as_array().into_iter().flatten() {
            let Some(email) = a["email"].as_str() else {
                continue;
            };
            let mailbox: crate::mail::Mailbox = serde_json::from_value(a.clone()).unwrap();
            let Json(data) = inbox(&ctx, service, email, &mailbox, None, false)
                .await
                .unwrap();
            let rows = data["messages"].as_array().unwrap();
            let mut html = 0;
            for row in rows {
                let Json(body) = inbox(&ctx, service, email, &mailbox, row["id"].as_str(), false)
                    .await
                    .unwrap();
                assert_eq!(body["account_email"], email);
                assert_eq!(body["id"], row["id"]);
                if body["html"].as_str().is_some_and(|h| !h.is_empty()) {
                    html += 1
                }
            }
            println!(
                "{service}: {} messages, {html} HTML, complete={}",
                rows.len(),
                data["complete"]
            );
        }
    }
}
