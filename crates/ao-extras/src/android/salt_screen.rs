//! User-initiated shortcut to the merchant's sign-in form. The test helper
//! can navigate, fill a focused email field, or run the full `auto` pipeline
//! that focuses the empty field, fills it and clicks Continue.
use super::{salt_sign_in::checked_session, tool};
use ao_core::{ApiError, ApiResult, Ctx};
use serde_json::{json, Value};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

const APK: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/salt-ui.apk"));
pub const SALT_SCREEN_AVAILABLE: bool = !APK.is_empty();
const PACKAGE: &str = "app.alwayson.saltui";
const COMPONENT: &str = "app.alwayson.saltui/.SignInScreen";

fn unavailable() -> ApiError {
    ApiError::bad("Couldn’t reach the sign-in screen. Open More, then Log In and use Type email.")
}

fn result(output: &[u8]) -> ApiResult<Value> {
    let text = String::from_utf8_lossy(output);
    let line = text
        .lines()
        .find_map(|l| l.strip_prefix("AO_RESULT "))
        .ok_or_else(unavailable)?;
    let mut parts = line.split_whitespace();
    match parts.next() {
        Some("ready") => {
            let pixels: Vec<u32> = parts
                .map(str::parse)
                .collect::<Result<_, _>>()
                .map_err(|_| unavailable())?;
            let [x, y, right, bottom, w, h] = pixels[..] else {
                return Err(unavailable());
            };
            if x >= right || y >= bottom || right > w || bottom > h {
                return Err(unavailable());
            }
            let field = [
                x as f64 / w as f64,
                y as f64 / h as f64,
                right as f64 / w as f64,
                bottom as f64 / h as f64,
            ];
            Ok(json!({"state":"ready","field":field}))
        }
        Some(state @ ("filled" | "occupied" | "menu" | "auto")) => Ok(json!({"state":state})),
        _ => Err(unavailable()),
    }
}

async fn shell(mut adb: Command, args: &[&str], data: &[u8]) -> ApiResult<Vec<u8>> {
    let run = async {
        let mut child = adb
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| unavailable())?;
        child
            .stdin
            .take()
            .ok_or_else(unavailable)?
            .write_all(data)
            .await
            .map_err(|_| unavailable())?;
        let output = child.wait_with_output().await.map_err(|_| unavailable())?;
        if !output.status.success() {
            return Err(unavailable());
        }
        Ok(output.stdout)
    };
    timeout(Duration::from_secs(18), run)
        .await
        .map_err(|_| unavailable())?
}

fn instruction(email: Option<&str>, auto: bool) -> ApiResult<String> {
    let mut params = String::new();
    if auto {
        params = "-e mode 'auto' ".to_string();
    }
    if let Some(address) = email {
        if address.len() > 254
            || !address.contains('@')
            || !address
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"+-@._".contains(&b))
        {
            return Err(ApiError::bad("Use Type email for this address."));
        }
        params.push_str(&format!("-e email '{address}' "));
    }
    Ok(format!("exec am instrument -w {params}{COMPONENT}\n"))
}

async fn run(mut adb: impl FnMut() -> Command, command: &str) -> ApiResult<Value> {
    // -R prevents replacing another installation. No package is removed unless
    // this exact invocation installed the bundled helper successfully.
    let installed = shell(
        adb(),
        &[
            "cmd",
            "package",
            "install",
            "-t",
            "-R",
            "-S",
            &APK.len().to_string(),
        ],
        APK,
    )
    .await?;
    if !installed.starts_with(b"Success") {
        return Err(unavailable());
    }
    let answer = shell(adb(), &[], command.as_bytes())
        .await
        .and_then(|data| result(&data));
    let removed = shell(adb(), &["cmd", "package", "uninstall", PACKAGE], &[]).await;
    if !matches!(removed, Ok(output) if output.starts_with(b"Success")) {
        return Err(ApiError::internal(
            "Couldn’t confirm removal of the temporary Android sign-in helper.",
        ));
    }
    answer
}

pub async fn salt_screen(
    ctx: &Ctx,
    device: &str,
    reset_ms: i64,
    email: Option<&str>,
    auto: bool,
) -> ApiResult<Value> {
    if !SALT_SCREEN_AVAILABLE {
        return Err(ApiError::unsupported(
            "Use the Android controls on this computer.",
        ));
    }
    let command = instruction(email, auto)?;
    let (serial, _guard) = checked_session(ctx, device, reset_ms).await?;
    let adb = || {
        let mut adb = Command::new(tool("platform-tools/adb"));
        adb.args(["-s", &serial, "shell", "-T"]);
        adb
    };
    run(adb, &command).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn only_removes_our_install_even_if_the_form_is_unavailable() {
        for (install, result, expected_calls, success) in [
            ("Failure", "filled", 1, false),
            ("Success", "unavailable", 3, false),
            ("Success", "ready 1 2 3 4 5 6", 3, true),
        ] {
            let mut calls = 0;
            let adb = || {
                calls += 1;
                let mut cmd = Command::new("/bin/sh");
                cmd.args(["-c", r#"
                    case "$STEP" in
                        1) test "$*" = "cmd package install -t -R -S $SIZE" || exit 1
                           cat >/dev/null
                           echo "$INSTALL" ;;
                        2) test "$#" = 0 || exit 1
                           read -r line || exit 1
                           test "$line" = "exec am instrument -w app.alwayson.saltui/.SignInScreen" || exit 1
                           echo "AO_RESULT $RESULT" ;;
                        3) test "$*" = "cmd package uninstall app.alwayson.saltui" || exit 1
                           echo Success ;;
                    esac
                "#, "fake-adb"])
                .env("STEP", calls.to_string())
                .env("SIZE", APK.len().to_string())
                .env("INSTALL", install)
                .env("RESULT", result);
                cmd
            };
            let reply = run(adb, &instruction(None, false).unwrap()).await;
            assert_eq!(calls, expected_calls);
            assert_eq!(reply.is_ok(), success);
        }
    }

    #[test]
    fn validates_onscreen_bounds_and_sanitizes_android_output() {
        let reply = result(b"unrelated\nAO_RESULT ready 10 50 90 75 100 100\r\n").unwrap();
        assert_eq!(reply, json!({"state":"ready","field":[0.1,0.5,0.9,0.75]}));
        for invalid in [
            "",
            "ready 0 0 1 1 0 0",
            "ready 20 10 10 20 100 100",
            "ready 0 0 111 5 100 100",
            "ready -1 0 1 1 1 1",
            "ready 1 2",
            "unknown",
        ] {
            assert!(result(format!("AO_RESULT {invalid}").as_bytes()).is_err());
        }
        assert_eq!(
            result(b"AO_RESULT filled\nprivate value").unwrap(),
            json!({"state":"filled"})
        );
    }

    #[test]
    fn email_is_a_single_address_argument() {
        assert!(instruction(None, false).unwrap().contains("instrument -w app."));
        assert!(instruction(None, true).unwrap().contains("-e mode 'auto'"));
        assert!(instruction(Some("a+b@example.test"), true).unwrap().contains("-e email 'a+b@example.test'"));
        assert!(instruction(Some("a+b@example.test"), false).is_ok());
        for bad in [
            "bad",
            "a@b.test'",
            "\n@host",
            "a@b; ls",
            "user@foo bar",
            "$a@b",
        ] {
            assert!(instruction(Some(bad), false).is_err());
            assert!(instruction(Some(bad), true).is_err());
        }
    }
}
