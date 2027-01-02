//! User-initiated shortcut to a merchant's sign-in form. The test helper can
//! navigate, fill a focused email field, or run the full `auto` pipeline that
//! focuses the empty field, fills it (and the password when present) and clicks
//! the submit button. Coffee Bean verification runs in a separate, temporary WebView.
use super::{salt_sign_in::checked_session, tool, COFFEE_BEAN_PACKAGE, INSOMNIA_PACKAGE, SALT_STRAW_PACKAGE};
use ao_core::{ApiError, ApiResult, Ctx};
use serde_json::{json, Value};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

const APK: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/salt-ui.apk"));
pub const SALT_SCREEN_AVAILABLE: bool = !APK.is_empty();
const VERIFY_APK: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/coffee-verify.apk"));
const VERIFY_PACKAGE: &str = "app.alwayson.coffeeverify";
const PACKAGE: &str = "app.alwayson.saltui";
const COMPONENT: &str = "app.alwayson.saltui/.SignInScreen";

/// Fixed fields for the synthetic saved card. Only the PAN is generated.
const CARD_EXPIRY: &str = "12/29";
const CARD_CVV: &str = "123";
const CARD_ZIP: &str = "90291";

/// Synthetic Visa test PAN mirroring the `visa-test-card` shell generator:
/// the 424242 test prefix, nine random digits and a Luhn check digit. These
/// are development fixtures, not payment credentials.
fn visa_test_number() -> String {
    let mut id = uuid::Uuid::new_v4().as_u128();
    let mut payload = String::from("424242");
    for _ in 0..9 {
        payload.push(char::from(b'0' + (id % 10) as u8));
        id /= 10;
    }
    let mut sum = 0;
    for (i, c) in payload.chars().enumerate() {
        let mut d = c as u32 - u32::from(b'0');
        if i % 2 == 0 {
            d *= 2;
            if d > 9 {
                d -= 9;
            }
        }
        sum += d;
    }
    payload.push(char::from(b'0' + ((10 - sum % 10) % 10) as u8));
    payload
}

fn unavailable() -> ApiError {
    ApiError::bad("Couldn't reach the sign-in screen. Open Log In and try again.")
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
        Some(state @ ("filled" | "occupied" | "menu" | "auto" | "signed_in" | "verification" | "loaded"
            | "code_sent" | "pending_code" | "switch_required" | "check_code"
            | "card" | "cards" | "card_added" | "card_added_unverified" | "card_occupied" | "card_manual"
            | "flavor" | "cart_opened" | "check_cart" | "choose_flavor"
            | "choose_pickup" | "login_needed" | "manual")) => Ok(json!({"state":state})),
        _ => Err(unavailable()),
    }
}

async fn shell(mut adb: Command, args: &[&str], data: &[u8], seconds: u64) -> ApiResult<Vec<u8>> {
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
    timeout(Duration::from_secs(seconds), run)
        .await
        .map_err(|_| unavailable())?
}

fn valid_token(value: &str, max: usize) -> bool {
    value.len() <= max
        && !value.is_empty()
        && value
            .chars()
            .all(|c| c.is_ascii_graphic() && c != '\'')
}

fn instruction(
    email: Option<&str>,
    password: Option<&str>,
    coupon: Option<&str>,
    mode: Option<&str>,
    package: &str,
) -> ApiResult<String> {
    if ![SALT_STRAW_PACKAGE, COFFEE_BEAN_PACKAGE, INSOMNIA_PACKAGE].contains(&package) {
        return Err(ApiError::bad("Unknown merchant package for the sign-in helper."));
    }
    let mode = mode.unwrap_or(if email.is_some() { "fill" } else { "navigate" });
    if !["navigate", "fill", "auto", "order"].contains(&mode)
        && !(package == INSOMNIA_PACKAGE && mode == "switch")
        && !(package == SALT_STRAW_PACKAGE && matches!(mode, "cards" | "card" | "scoop" | "cart")) {
        return Err(ApiError::bad("Unknown helper mode."));
    }
    let mut params = format!("-e package '{package}' -e mode '{mode}' ");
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
    if let Some(secret) = password {
        if !valid_token(secret, 254) {
            return Err(ApiError::bad("Use a simpler password for the Android helper."));
        }
        params.push_str(&format!("-e password '{secret}' "));
    }
    if let Some(code) = coupon {
        if !valid_token(code, 64) {
            return Err(ApiError::bad("Use a simpler coupon code."));
        }
        params.push_str(&format!("-e coupon '{code}' "));
    }
    Ok(format!("exec am instrument -w {params}{COMPONENT}\n"))
}

async fn run(
    mut adb: impl FnMut() -> Command,
    command: &str,
    apk: &[u8],
    package: &str,
) -> ApiResult<Value> {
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
            &apk.len().to_string(),
        ],
        apk,
        18,
    )
    .await?;
    if !installed.starts_with(b"Success") {
        return Err(unavailable());
    }
    // Allow time for Insomnia's cold-start video before navigating to Sign In.
    let seconds = if command.contains(INSOMNIA_PACKAGE)
        || ["cards", "card", "scoop", "cart"].iter().any(|mode| command.contains(&format!("-e mode '{mode}'"))) {
        60
    } else {
        18
    };
    let answer = shell(adb(), &[], command.as_bytes(), seconds)
        .await
        .and_then(|data| result(&data));
    let removed = shell(adb(), &["cmd", "package", "uninstall", package], &[], 18).await;
    if !matches!(removed, Ok(output) if output.starts_with(b"Success")) {
        return Err(ApiError::internal(
            "Couldn't confirm removal of the temporary Android sign-in helper.",
        ));
    }
    answer
}

async fn screen(ctx: &Ctx, device: &str, reset_ms: i64, command: String) -> ApiResult<Value> {
    if !SALT_SCREEN_AVAILABLE {
        return Err(ApiError::unsupported(
            "Use the Android controls on this computer.",
        ));
    }
    let (serial, _guard) = checked_session(ctx, device, reset_ms).await?;
    let adb = || {
        let mut adb = Command::new(tool("platform-tools/adb"));
        adb.args(["-s", &serial, "shell", "-T"]);
        adb
    };
    run(adb, &command, APK, PACKAGE).await
}

/// Salt & Straw sign-in shortcut. `auto` runs the whole fill-and-submit pipeline.
pub async fn salt_screen(
    ctx: &Ctx,
    device: &str,
    reset_ms: i64,
    email: Option<&str>,
    mode: Option<&str>,
) -> ApiResult<Value> {
    let command = instruction(email, None, None, mode, SALT_STRAW_PACKAGE)?;
    screen(ctx, device, reset_ms, command).await
}

/// Coffee Bean sign-in shortcut. Fills the email and password and, in `auto`
/// mode, clicks the login button without a human tap.
pub async fn coffee_screen(
    ctx: &Ctx,
    device: &str,
    reset_ms: i64,
    credentials: Option<(&str, &str)>,
    auto: bool,
) -> ApiResult<Value> {
    let (email, password) = credentials.unzip();
    let command = instruction(email, password, None, auto.then_some("auto"), COFFEE_BEAN_PACKAGE)?;
    screen(ctx, device, reset_ms, command).await
}

pub async fn insomnia_screen(
    ctx: &Ctx,
    device: &str,
    reset_ms: i64,
    email: &str,
    code: Option<&str>,
    switch_account: bool,
) -> ApiResult<Value> {
    let mode = if switch_account { "switch" } else { "auto" };
    let mut command = instruction(Some(email), None, None, Some(mode), INSOMNIA_PACKAGE)?;
    if let Some(code) = code {
        if code.len() != 4 || !code.bytes().all(|b| b.is_ascii_digit()) {
            return Err(ApiError::bad("Expected a four-digit Insomnia login code."));
        }
        command = command.replace(COMPONENT, &format!("-e otp '{code}' {COMPONENT}"));
    }
    screen(ctx, device, reset_ms, command).await
}

/// Salt & Straw saved-card shortcut. Opens Saved Cards, fills the add-card
/// form with a fresh synthetic Visa test PAN and the fixed expiry, CVV and
/// ZIP constants, then taps Save. Never touches a real card credential.
pub async fn salt_card_screen(
    ctx: &Ctx,
    device: &str,
    reset_ms: i64,
) -> ApiResult<Value> {
    let mut command = instruction(None, None, None, Some("card"), SALT_STRAW_PACKAGE)?;
    let extras = format!(
        "-e card_number '{}' -e card_expiry '{}' -e card_cvv '{}' -e card_zip '{}' ",
        visa_test_number(),
        CARD_EXPIRY,
        CARD_CVV,
        CARD_ZIP
    );
    command = command.replace(COMPONENT, &format!("{extras}{COMPONENT}"));
    screen(ctx, device, reset_ms, command).await
}

/// Salt & Straw order shortcut. Drives the in-app checkout toward the card
/// entry step and stops there; it never taps the final order-submit button.
pub async fn salt_order_screen(
    ctx: &Ctx,
    device: &str,
    reset_ms: i64,
    coupon: Option<&str>,
) -> ApiResult<Value> {
    let command = instruction(None, None, coupon, Some("order"), SALT_STRAW_PACKAGE)?;
    screen(ctx, device, reset_ms, command).await
}

fn verification_command(url: &str) -> ApiResult<String> {
    if !valid_token(url, 2000)
        || !["https://coffeebeanrewards.com/verify/", "https://www.coffeebeanrewards.com/verify/"]
            .iter().any(|prefix| url.strip_prefix(prefix).is_some_and(|token| !token.is_empty()))
    {
        return Err(ApiError::bad("Invalid Coffee Bean verification link."));
    }
    Ok(format!("exec am instrument -w -e url '{url}' {VERIFY_PACKAGE}/.Verify\n"))
}

/// Keep the original Android session locked until both helpers have been removed.
/// The WebView never receives credentials and the sign-in helper has no network permission.
pub async fn verify_coffee(
    ctx: &Ctx,
    device: &str,
    reset_ms: i64,
    url: &str,
    email: &str,
    password: &str,
) -> ApiResult<Value> {
    if VERIFY_APK.is_empty() || !SALT_SCREEN_AVAILABLE {
        return Err(ApiError::unsupported("Android verification is unavailable on this computer."));
    }
    let verify = verification_command(url)?;
    let login = instruction(Some(email), Some(password), None, Some("auto"), COFFEE_BEAN_PACKAGE)?;
    let (serial, _guard) = checked_session(ctx, device, reset_ms).await?;
    let adb = || {
        let mut adb = Command::new(tool("platform-tools/adb"));
        adb.args(["-s", &serial, "shell", "-T"]);
        adb
    };
    let response = run(adb, &verify, VERIFY_APK, VERIFY_PACKAGE).await
        .map_err(|_| ApiError::bad("Coffee Bean could not load the verification link. Refresh your inbox and try again."))?;
    if response["state"] != "loaded" {
        return Err(ApiError::bad("Coffee Bean verification did not finish."));
    }
    // Restore Coffee Bean if a previous attempt left the emulator in another app.
    let phone = serial.clone();
    tokio::task::spawn_blocking(move || super::launch_coffee_bean(&phone))
        .await.map_err(ApiError::internal)??;
    run(adb, &login, APK, PACKAGE).await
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
                           test "$line" = "exec am instrument -w -e package 'com.thanx.saltandstraw' -e mode 'navigate' app.alwayson.saltui/.SignInScreen" || exit 1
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
            let reply = run(adb, &instruction(None, None, None, None, SALT_STRAW_PACKAGE).unwrap(), APK, PACKAGE).await;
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
        assert_eq!(
            result(b"AO_RESULT auto").unwrap(),
            json!({"state":"auto"})
        );
    }

    #[test]
    fn email_and_password_are_single_quoted_arguments() {
        let salt = instruction(None, None, None, None, SALT_STRAW_PACKAGE).unwrap();
        assert!(salt.contains("am instrument -w"));
        assert!(salt.contains("-e package 'com.thanx.saltandstraw'"));
        assert!(salt.contains("-e mode 'navigate'"));
        let auto = instruction(Some("a+b@example.test"), Some("Aa1!secret123"), None, Some("auto"), COFFEE_BEAN_PACKAGE).unwrap();
        assert!(auto.contains("-e mode 'auto'"));
        assert!(auto.contains("-e email 'a+b@example.test'"));
        assert!(auto.contains("-e password 'Aa1!secret123'"));
        assert!(auto.contains("-e package 'com.coffeebean.apps.production'"));
        let order = instruction(None, None, Some("WELCOME10"), Some("order"), SALT_STRAW_PACKAGE).unwrap();
        assert!(order.contains("-e mode 'order'"));
        assert!(order.contains("-e coupon 'WELCOME10'"));
        for bad in ["bad", "a@b.test'", "\n@host", "a@b; ls", "user@foo bar", "$a@b"] {
            assert!(instruction(Some(bad), None, None, None, SALT_STRAW_PACKAGE).is_err());
        }
        for bad in ["", "pass'word", "pass\nword", "pass\u{1}word"] {
            assert!(instruction(None, Some(bad), None, None, SALT_STRAW_PACKAGE).is_err());
        }
        for bad in ["", "code'quote", "code with space'"] {
            assert!(instruction(None, None, Some(bad), Some("order"), SALT_STRAW_PACKAGE).is_err());
        }
        assert!(instruction(None, None, None, Some("submit"), SALT_STRAW_PACKAGE).is_err());
        assert!(instruction(None, None, None, None, "com.evil.app").is_err());
    }

    #[test]
    fn generated_visa_pan_is_sixteen_digits_luhn_valid_and_visa_shaped() {
        for _ in 0..200 {
            let pan = visa_test_number();
            assert_eq!(pan.len(), 16, "{pan}");
            assert!(pan.starts_with('4'), "{pan}");
            assert!(pan.chars().all(|c| c.is_ascii_digit()), "{pan}");
            let mut sum = 0;
            for (i, c) in pan.chars().rev().enumerate() {
                let mut d = c as u32 - u32::from(b'0');
                if i % 2 == 1 {
                    d *= 2;
                    if d > 9 {
                        d -= 9;
                    }
                }
                sum += d;
            }
            assert_eq!(sum % 10, 0, "{pan}");
        }
    }

    #[test]
    fn card_mode_passes_fixed_fields_and_parses_card_results() {
        let command = instruction(None, None, None, Some("card"), SALT_STRAW_PACKAGE).unwrap();
        assert!(command.contains("-e mode 'card'"));
        for state in ["card", "card_added", "card_added_unverified", "card_occupied", "card_manual"] {
            assert_eq!(result(format!("AO_RESULT {state}").as_bytes()).unwrap()["state"], state);
        }
        for other in [INSOMNIA_PACKAGE, COFFEE_BEAN_PACKAGE] {
            assert!(instruction(None, None, None, Some("card"), other).is_err());
        }
    }

    #[test]
    fn salt_navigation_is_merchant_scoped() {
        for mode in ["cards", "card", "scoop", "cart"] {
            assert!(instruction(None, None, None, Some(mode), SALT_STRAW_PACKAGE).is_ok());
            for other in [INSOMNIA_PACKAGE, COFFEE_BEAN_PACKAGE] {
                assert!(instruction(None, None, None, Some(mode), other).is_err());
            }
        }
        for state in ["cards", "flavor", "choose_flavor", "cart_opened", "check_cart", "manual"] {
            assert_eq!(result(format!("AO_RESULT {state}").as_bytes()).unwrap()["state"], state);
        }
    }

    #[test]
    fn only_insomnia_can_switch_accounts() {
        assert!(instruction(Some("a@example.test"), None, None, Some("switch"), SALT_STRAW_PACKAGE).is_err());
        assert!(instruction(Some("a@example.test"), None, None, Some("switch"), COFFEE_BEAN_PACKAGE).is_err());
        let login = instruction(Some("a@example.test"), None, None, Some("switch"), INSOMNIA_PACKAGE).unwrap();
        assert!(login.contains("-e package 'com.insomniacookies.insomnia' -e mode 'switch'"));
        for state in ["code_sent", "pending_code", "switch_required", "check_code", "signed_in"] {
            assert_eq!(result(format!("AO_RESULT {state}").as_bytes()).unwrap()["state"], state);
        }
    }

    #[test]
    fn verification_is_scoped_to_the_background_helper() {
        let url = "https://www.coffeebeanrewards.com/verify/abc123";
        let command = verification_command(url).unwrap();
        assert_eq!(command, format!("exec am instrument -w -e url '{url}' app.alwayson.coffeeverify/.Verify\n"));
        assert_eq!(result(b"AO_RESULT loaded").unwrap()["state"], "loaded");
        assert!(result(b"AO_RESULT failed").is_err());
        for bad in [
            "http://coffeebeanrewards.com/verify/test",
            "https://coffeebeanrewards.com.evil.test/verify/test",
            "https://coffeebeanrewards.com/verify/",
            "https://coffeebeanrewards.com/verify/a'b",
            "https://coffeebeanrewards.com/verify/a b",
        ] {
            assert!(verification_command(bad).is_err());
        }
    }
}
