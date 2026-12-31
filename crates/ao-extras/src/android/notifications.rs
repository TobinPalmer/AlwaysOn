//! Set the notification default once per clean emulator. This includes built-in
//! apps as well as the installed templates, without granting other permissions.
use super::adb;

const POST: &str = "android.permission.POST_NOTIFICATIONS";

// Only use installed packages for Android's owner. The dump can also contain
// older, hidden copies of system APKs and permissions for other profiles.
fn pending(dump: &str) -> Option<Vec<&str>> {
    let (_, packages) = dump.split_once("Packages:\n")?;
    let mut denied = Vec::new();
    let mut package = None;
    let mut owner = false;
    let mut seen = false;
    for line in packages.lines() {
        if !line.is_empty() && !line.starts_with(' ') {
            break;
        }
        let line = line.trim_start();
        if let Some(header) = line.strip_prefix("Package [") {
            let (name, _) = header.split_once(']')?;
            if name.is_empty()
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'.')
            {
                return None;
            }
            package = Some(name);
            owner = false;
        } else if line.starts_with("User ") {
            owner = line.starts_with("User 0:")
                && line.split_whitespace().any(|s| s == "installed=true");
        } else if owner
            && line
                .strip_prefix(POST)
                .is_some_and(|state| state.starts_with(": granted="))
        {
            seen = true;
            if line.contains("granted=false")
                && !line.contains("SYSTEM_FIXED")
                && !line.contains("POLICY_FIXED")
            {
                denied.push(package?);
            }
        }
    }
    seen.then_some(denied)
}

fn read(serial: &str) -> Option<String> {
    let out = adb(serial, &["shell", "dumpsys", "package", "packages"]).ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

pub(super) fn grant(serial: &str) -> bool {
    // Earlier versions have no runtime notification permission.
    if adb(serial, &["shell", "getprop", "ro.build.version.sdk"]).is_ok_and(|out| {
        String::from_utf8_lossy(&out.stdout)
            .trim()
            .parse::<u32>()
            .is_ok_and(|sdk| sdk < 33)
    }) {
        return true;
    }
    // Android may still be finalizing system app permissions during first boot.
    // Re-read after granting and retry only the packages still missing access.
    for pass in 0..=3 {
        if pass > 0 {
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        let Some(dump) = read(serial) else { continue };
        let Some(packages) = pending(&dump) else {
            continue;
        };
        if packages.is_empty() {
            return true;
        }
        if pass == 3 {
            break;
        }
        for package in packages {
            // Continue through the list if a particular system app rejects a grant.
            let _ = adb(
                serial,
                &["shell", "pm", "grant", "--user", "0", package, POST],
            );
        }
    }
    tracing::warn!("Could not confirm all Android notification grants");
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_grant_missing_owner_permissions_on_installed_apps() {
        let dump = format!(
            "Packages:
  Package [com.android.chrome] (1234):
    User 0: installed=true
      {POST}: granted=false, flags=[]
  Package [org.example.app_2] (1235):
    User 0: installed=true
      {POST}: granted=false, flags=[ USER_SENSITIVE_WHEN_DENIED]
  Package [org.example.another] (1236):
    User 0: installed=true
      {POST}: granted=true
      android.permission.CAMERA: granted=false
    User 10: installed=true
      {POST}: granted=false
  Package [org.example.locked] (1237):
    User 0: installed=true
      {POST}: granted=false, flags=[ POLICY_FIXED]
  Package [org.example.removed] (1238):
    User 0: installed=false
      {POST}: granted=false
Hidden system packages:
  Package [com.android.chrome] (1234):
    User 0: installed=true
      {POST}: granted=false"
        );
        assert_eq!(
            pending(&dump).unwrap(),
            ["com.android.chrome", "org.example.app_2"]
        );
        assert!(pending(&dump.replace("granted=false", "granted=true"))
            .unwrap()
            .is_empty());
        assert!(pending(&dump.replace("com.android.chrome", "bad;name")).is_none());
        assert!(pending("Packages:\n").is_none());
    }
}
