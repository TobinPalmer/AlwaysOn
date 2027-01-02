use super::*;
use crate::inbox::MailQuery;
use ao_extras::android::{insomnia_screen, open_insomnia};
use std::time::Duration;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct OpenAccount {
    account_id: String,
    device: String,
    device_reset_ms: i64,
    #[serde(default)]
    switch_account: bool,
}

static SIGNING_IN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn login_message(row: &Value, since: i64) -> bool {
    row["from"]["address"]
        .as_str()
        .is_some_and(|s| s.eq_ignore_ascii_case("noreply@insomniacookies.com"))
        && row["subject"] == "Your Insomnia Cookies login code"
        && row["received_at"]
            .as_str()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .is_some_and(|time| time.timestamp_millis() >= since)
}

fn login_code(message: &Value) -> Option<String> {
    for key in ["text", "html"] {
        let Some(body) = message[key].as_str() else {
            continue;
        };
        let Some((_, rest)) = body.split_once("login verification code is:") else {
            continue;
        };
        let text = rest
            .trim_start()
            .trim_start_matches("<strong>")
            .trim_start();
        let digits = text.split(|c: char| !c.is_ascii_digit()).next()?;
        if digits.len() == 4 {
            return Some(digits.to_owned());
        }
    }
    None
}

async fn wait_for_code(ctx: &Ctx, a: &InsomniaAccount, since: i64) -> Option<String> {
    loop {
        let query = MailQuery {
            email: Some(a.email.clone()),
            id: None,
        };
        let Json(data) = super::inbox(State(ctx.clone()), Query(query)).await.ok()?;
        if let Some(row) = data["messages"]
            .as_array()?
            .iter()
            .find(|row| login_message(row, since))
        {
            let detail = MailQuery {
                email: Some(a.email.clone()),
                id: Some(row["id"].as_str()?.to_owned()),
            };
            let Json(message) = super::inbox(State(ctx.clone()), Query(detail)).await.ok()?;
            return login_code(&message);
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

pub(super) async fn open_account(
    State(ctx): State<Ctx>,
    Json(req): Json<OpenAccount>,
) -> ApiResult<Json<Value>> {
    tokio::spawn(async move {
        let _guard = SIGNING_IN
            .try_lock()
            .map_err(|_| ApiError::Conflict("An Insomnia sign-in is already running.".into()))?;
        let cfg: InsomniaConfig = ctx.module_config("insomnia");
        let a = &cfg.accounts[cfg.index(&req.account_id)?];
        if a.status == Status::Pending {
            return Err(ApiError::bad("Verify the signup text first."));
        }
        let instance = open_insomnia(ctx.clone(), req.device.clone(), req.device_reset_ms).await?;
        let since = ao_core::now_ms();
        let mut result = insomnia_screen(
            &ctx,
            &req.device,
            req.device_reset_ms,
            &a.email,
            None,
            req.switch_account,
        )
        .await?;
        if result["state"] == "code_sent" && a.mailbox.configured() {
            if let Ok(Some(code)) =
                tokio::time::timeout(Duration::from_secs(60), wait_for_code(&ctx, a, since)).await
            {
                result = insomnia_screen(
                    &ctx,
                    &req.device,
                    req.device_reset_ms,
                    &a.email,
                    Some(&code),
                    false,
                )
                .await?;
            }
        }
        Ok(Json(json!({"instance":instance,"state":result["state"]})))
    })
    .await
    .map_err(|_| ApiError::internal("Android sign-in was interrupted."))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_fresh_login_mail_and_exact_four_digits() {
        let mut row = json!({"subject":"Your Insomnia Cookies login code","from":{"address":"noreply@insomniacookies.com"},
            "received_at":"2027-01-01T00:00:00Z","html":"<p>Your Insomnia Cookies login verification code is: <strong>0042</strong></p>"});
        assert!(login_message(&row, 1798761600000));
        assert!(!login_message(&row, 1798761600001));
        assert_eq!(login_code(&row).as_deref(), Some("0042"));
        row["from"]["address"] = json!("other@example.test");
        assert!(!login_message(&row, 0));
        assert!(login_code(&json!({"text":"login verification code is: 12345"})).is_none());
        assert!(login_code(&json!({"text":"Copyright 2027"})).is_none());
    }
}
