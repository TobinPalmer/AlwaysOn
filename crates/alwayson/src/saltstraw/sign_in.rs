//! A tap in the current device session opens the newest merchant sign-in email.
//! List responses contain only a message ID. The phone never supplies a URL.
use super::{config, SaltStrawAccount, SaltStrawConfig, WRITING};
use ao_core::{ApiError, ApiResult, Ctx};
use ao_extras::android::SaltSignIn;
use axum::{extract::State, Json};
use chrono::DateTime;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    email: String,
    device: String,
    device_reset_ms: i64,
    message_id: String,
}

impl Request {
    fn account<'a>(&self, config: &'a mut SaltStrawConfig) -> ApiResult<&'a mut SaltStrawAccount> {
        config
            .accounts
            .iter_mut()
            .find(|account| {
                !self.device.is_empty()
                    && self.device == account.device
                    && self.device_reset_ms == account.device_reset_ms
                    && self.email == account.email
                    && !self.message_id.is_empty()
                    && self.message_id != account.opened_sign_in
            })
            .ok_or_else(|| {
                ApiError::Conflict("This sign-in has changed. Refresh the inbox.".into())
            })
    }
}

fn timestamp(date: &str) -> Option<i64> {
    Some(DateTime::parse_from_rfc3339(date).ok()?.timestamp_millis())
}

fn newest<'a>(account: &SaltStrawAccount, data: &'a Value, now: i64) -> Option<&'a str> {
    if account.device.is_empty() || data["complete"] != true {
        return None;
    }
    // The archive is sorted newest first. Never fall back to an older code
    // if this message has expired, has been opened or is malformed.
    let row = data["messages"].as_array()?.iter().find(|row| {
        let subject = row["subject"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase();
        row["account_email"] == account.email
            && row["from"]["address"]
                .as_str()
                .is_some_and(|from| from.eq_ignore_ascii_case("saltandstraw@emails.thanx.com"))
            && subject.contains("log in to your")
            && subject.contains("salt")
            && subject.contains("straw")
    })?;
    let id = row["id"].as_str()?;
    let received = timestamp(row["received_at"].as_str()?)?;
    let created = timestamp(&account.created_at)?;
    (!id.is_empty()
        && id != account.opened_sign_in
        && received >= created - 30_000
        && received >= account.sign_in_since_ms
        && (-30_000..=600_000).contains(&(now - received)))
    .then_some(id)
}

fn link(body: &Value) -> Option<SaltSignIn> {
    let mut urls = ["html", "text"]
        .into_iter()
        .filter_map(|field| body[field].as_str())
        .flat_map(|part| part.split(|c: char| c.is_whitespace() || "<>\"'".contains(c)))
        .filter(|s| s.starts_with("https://auth.thanx.com/magic?"));
    let url = urls.next()?;
    if urls.any(|other| other != url) {
        return None;
    }
    SaltSignIn::from_email_url(url)
}

pub(super) async fn pending(
    ctx: &Ctx,
    account: &SaltStrawAccount,
    data: &Value,
) -> Option<(String, SaltSignIn)> {
    let id = newest(account, data, ao_core::now_ms())?;
    let Json(body) = crate::inbox::inbox(ctx, "saltstraw", &account.email, &account.mailbox, Some(id), false)
        .await
        .ok()?;
    if body["account_email"] != account.email {
        return None;
    }
    Some((id.into(), link(&body)?))
}

pub(super) async fn open(
    State(ctx): State<Ctx>,
    Json(req): Json<Request>,
) -> ApiResult<Json<Value>> {
    let mut before = config(ctx.module_config("saltstraw"));
    let account = req.account(&mut before)?;
    let Json(data) = crate::inbox::inbox(
        &ctx,
        "saltstraw",
        &account.email,
        &account.mailbox,
        None,
        false,
    )
    .await?;
    let (id, link) = pending(&ctx, account, &data)
        .await
        .filter(|(id, _)| *id == req.message_id)
        .ok_or_else(|| {
            ApiError::Conflict(
                "Refresh the inbox or request a new sign-in email in Salt & Straw.".into(),
            )
        })?;

    // Finish a dispatched request even if the phone goes to sleep. Recheck
    // the account after network I/O and serialize with deletion and resubmits.
    tokio::spawn(async move {
        let _guard = WRITING
            .try_lock()
            .map_err(|_| ApiError::Conflict("Account update in progress.".into()))?;
        let mut current = config(ctx.module_config("saltstraw"));
        let account = req.account(&mut current)?;
        link.open(&ctx, &account.device, account.device_reset_ms)
            .await?;
        account.opened_sign_in = id;
        ctx.save_module_config("saltstraw", &current).map_err(|_| {
            ApiError::internal("Link opened. Couldn’t save its status. Check the app.")
        })?;
        Ok(Json(json!({"opened":true})))
    })
    .await
    .map_err(|_| ApiError::internal("Sign-in interrupted. Check the app."))?
}

#[cfg(test)]
mod tests {
    use super::*;

    const URL: &str =
        "https://auth.thanx.com/magic?redirect_to=saltandstraw%3A%2F%2Fmagic%3Fcode%3Dexample_123";

    fn account() -> SaltStrawAccount {
        SaltStrawAccount {
            email: "example@example.test".into(),
            device: "phone".into(),
            device_reset_ms: 77,
            created_at: "2026-12-31T10:00:00Z".into(),
            ..Default::default()
        }
    }

    fn inbox() -> Value {
        let row = |id: &str| {
            json!({
                "id":id, "account_email":account().email, "received_at":"2026-12-31T02:01:00-08:00",
                "from":{"address":"saltandstraw@emails.thanx.com"},
                "subject":"Log in to your Salt & Straw account"
            })
        };
        json!({"complete":true, "messages":[{"id":"newsletter"},row("newest"),row("previous")]})
    }

    #[test]
    fn only_the_latest_fresh_matching_email_is_offered() {
        let now = timestamp("2026-12-31T10:02:00Z").unwrap();
        let mut account = account();
        let mut data = inbox();
        assert_eq!(newest(&account, &data, now), Some("newest"));
        assert_eq!(newest(&account, &data, now + 600_000), None);
        assert_eq!(newest(&account, &data, now - 120_000), None);
        account.sign_in_since_ms = now;
        assert!(newest(&account, &data, now).is_none());
        account.sign_in_since_ms = now - 60_000;
        assert_eq!(newest(&account, &data, now), Some("newest"));
        account.opened_sign_in = "newest".into();
        assert!(newest(&account, &data, now).is_none());
        account.opened_sign_in.clear();
        data["messages"][1]["received_at"] = json!("bad date");
        assert!(newest(&account, &data, now).is_none());
        data["messages"][1]["received_at"] = json!("2026-12-31T09:58:30Z");
        assert!(newest(&account, &data, now).is_none());
    }

    #[test]
    fn mismatched_or_untrusted_mail_is_ignored() {
        let now = timestamp("2026-12-31T10:02:00Z").unwrap();
        for (path, value) in [
            ("/complete", json!(false)),
            ("/messages/1/account_email", json!("other@example.test")),
            (
                "/messages/1/from/address",
                json!("saltandstraw@emails.thanx.com.invalid"),
            ),
            ("/messages/1/subject", json!("This month's flavors")),
        ] {
            let mut data = inbox();
            data["messages"].as_array_mut().unwrap().pop();
            *data.pointer_mut(path).unwrap() = value;
            assert!(newest(&account(), &data, now).is_none());
        }
    }

    #[test]
    fn reads_html_or_text_and_rejects_conflicting_links() {
        let html = format!("<a href=\"{URL}\">Sign in</a>");
        assert!(link(&json!({"html":html,"text":URL})).is_some());
        assert!(link(&json!({"text":URL})).is_some());
        assert!(link(&json!({"html":html,"text":format!("{URL}different")})).is_none());
        assert!(link(&json!({"html":"<a href=\"https://example.test\">Open</a>"})).is_none());
    }

    #[test]
    fn binds_the_request_to_an_active_account_and_one_device_session() {
        let mut config = SaltStrawConfig {
            accounts: vec![account()],
            ..Default::default()
        };
        let mut request = Request {
            device: "phone".into(),
            device_reset_ms: 77,
            email: account().email,
            message_id: "new".into(),
        };
        assert!(request.account(&mut config).is_ok());
        request.device_reset_ms = 78;
        assert!(request.account(&mut config).is_err());
        request.device_reset_ms = 77;
        request.device = "wrong".into();
        assert!(request.account(&mut config).is_err());
        request.device = "phone".into();
        config.accounts[0].opened_sign_in = "new".into();
        assert!(request.account(&mut config).is_err());
        config.deleted_accounts.push(config.accounts.pop().unwrap());
        request.message_id = "another".into();
        assert!(request.account(&mut config).is_err());
        assert!(
            serde_json::from_value::<Request>(json!({"device":"phone","device_reset_ms":77,
            "email":account().email,"message_id":"new","url":URL}))
            .is_err()
        );
    }
}
