//! Open the merchant's email link in the selected emulator. Never accept an
//! arbitrary intent, browser destination or package name from a paired phone.
use super::{find_instance, instance_activity, matches_avd, store, tool, LIFECYCLE};
use ao_core::{ApiError, ApiResult, Ctx};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command};

// No Debug or Serialize: this is a short-lived sign-in secret.
pub struct SaltSignIn(String);

pub(super) async fn checked_session(
    ctx: &Ctx,
    device: &str,
    reset_ms: i64,
) -> ApiResult<(String, tokio::sync::MutexGuard<'static, ()>)> {
    let _guard = LIFECYCLE
        .try_lock()
        .map_err(|_| ApiError::Conflict("Android is busy. Try again shortly.".into()))?;
    let instance = find_instance(&store(ctx), device)?;
    let disconnected = || ApiError::Conflict("Reopen the app on the original Android device.".into());
    if instance.last_reset_ms != reset_ms || !instance.salt_straw_installed || !instance.running {
        return Err(disconnected());
    }
    let serial = instance.serial.clone().ok_or_else(disconnected)?;
    let session = instance.clone();
    let probe_serial = serial.clone();
    let check = tokio::task::spawn_blocking(move || {
        matches_avd(&instance)
            && !instance.android_id.is_empty()
            && instance.android_id == super::device_id(&probe_serial)
    });
    if !matches!(
        tokio::time::timeout(Duration::from_secs(5), check).await,
        Ok(Ok(true))
    ) {
        return Err(disconnected());
    }
    super::idle::input(&session)?;
    instance_activity(device);
    Ok((serial, _guard))
}

impl SaltSignIn {
    pub fn from_email_url(raw: &str) -> Option<Self> {
        let query = raw.strip_prefix("https://auth.thanx.com/magic?redirect_to=")?;
        if query.len() > 4096 || query.contains(['&', '#']) {
            return None;
        }
        let outer = reqwest::Url::parse(raw).ok()?;
        let (_, redirect) = outer.query_pairs().next()?;
        let code = redirect.strip_prefix("saltandstraw://magic?code=")?;
        if !(8..=2048).contains(&code.len())
            || !code
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
        {
            return None;
        }
        Some(Self(redirect.into_owned()))
    }

    pub async fn open(self, ctx: &Ctx, device: &str, reset_ms: i64) -> ApiResult<()> {
        let (serial, _guard) = checked_session(ctx, device, reset_ms).await?;
        let adb = Command::new(tool("platform-tools/adb"));
        let opened =
            tokio::time::timeout(Duration::from_secs(20), self.dispatch(adb, &serial)).await;
        if !matches!(opened, Ok(Ok(true))) {
            return Err(ApiError::bad(
                "Couldn’t confirm the link opened. Check the app before retrying.",
            ));
        }
        Ok(())
    }

    async fn dispatch(self, mut adb: Command, serial: &str) -> std::io::Result<bool> {
        // Pipe the fixed command over stdin. Do not put the URL in the host
        // process list or include the output (Android echoes it) in an error.
        let mut child = adb
            .args(["-s", serial, "shell", "-T"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        let command = format!(
            "exec am start -W -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -p com.thanx.saltandstraw -d '{}'\n",
            self.0
        );
        child
            .stdin
            .take()
            .ok_or_else(|| std::io::Error::other("Android input unavailable"))?
            .write_all(command.as_bytes())
            .await?;
        let output = child.wait_with_output().await?;
        Ok(output.status.success()
            && String::from_utf8_lossy(&output.stdout)
                .lines()
                .any(|l| l.trim() == "Status: ok"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn sends_only_the_approved_app_intent_over_stdin_and_checks_android_status() {
        for (response, expected) in [("Status: ok", true), ("Error: no activity", false)] {
            let mut adb = Command::new("/bin/sh");
            adb.args(["-c", r#"
                test "$*" = "-s emulator-test shell -T" || exit 1
                read -r line || exit 1
                test "$line" = "exec am start -W -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -p com.thanx.saltandstraw -d 'saltandstraw://magic?code=fixture_123'" || exit 1
                echo "$RESULT"
            "#, "fake-adb"]).env("RESULT", response);
            let link = SaltSignIn::from_email_url("https://auth.thanx.com/magic?redirect_to=saltandstraw%3A%2F%2Fmagic%3Fcode%3Dfixture_123").unwrap();
            assert_eq!(link.dispatch(adb, "emulator-test").await.unwrap(), expected);
        }
    }

    #[test]
    fn accepts_only_the_official_app_destination() {
        const LINK: &str = "https://auth.thanx.com/magic?redirect_to=saltandstraw%3A%2F%2Fmagic%3Fcode%3Dexample_123";
        assert!(SaltSignIn::from_email_url(LINK).is_some());
        for unsafe_link in [
            LINK.replace("https:", "http:"),
            LINK.replace("thanx.com", "thanx.com.example.org"),
            LINK.replace("auth.", "user@auth."),
            LINK.replace("saltandstraw", "https"),
            LINK.replace("magic%3F", "other%3F"),
            LINK.replace("example_123", ""),
            LINK.replace("example_123", "bad%27%3Bexit"),
            format!("{LINK}%26next%3Dexample"),
            format!("{LINK}&redirect_to=other"),
            format!("{LINK}#fragment"),
        ] {
            assert!(SaltSignIn::from_email_url(&unsafe_link).is_none());
        }
    }
}
