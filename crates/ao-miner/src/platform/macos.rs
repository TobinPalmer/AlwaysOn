use std::time::Duration;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
}

/// Seconds since the last keyboard / mouse / trackpad input in the login session.
pub fn idle_seconds() -> Option<u64> {
    // kCGEventSourceStateCombinedSessionState, kCGAnyInputEventType
    let s = unsafe { CGEventSourceSecondsSinceLastEventType(0, u32::MAX) };
    if s.is_finite() && s >= 0.0 {
        return Some(s as u64);
    }
    // No window-server session: fall back to the HID system's counter.
    let out = ao_core::cmd::std_command("/usr/sbin/ioreg").args(["-c", "IOHIDSystem", "-d", "4"]).output().ok()?;
    parse_hid_idle(&String::from_utf8_lossy(&out.stdout))
}

/// `"HIDIdleTime" = 964010250` (nanoseconds) from `ioreg -c IOHIDSystem`.
fn parse_hid_idle(text: &str) -> Option<u64> {
    let l = text.lines().find(|l| l.contains("\"HIDIdleTime\""))?;
    let ns: u64 = l.split('=').nth(1)?.trim().parse().ok()?;
    Some(ns / 1_000_000_000)
}

pub async fn on_ac_power() -> Option<bool> {
    let out = ao_core::cmd::run("pmset", &["-g", "batt"], Duration::from_secs(3)).await;
    if !out.ok() {
        return None;
    }
    if out.stdout.contains("'AC Power'") {
        Some(true)
    } else if out.stdout.contains("'Battery Power'") {
        Some(false)
    } else {
        None
    }
}

/// Steam install root (`~/Library/Application Support/Steam`). Unverified on a real Mac.
pub fn steam_roots() -> Vec<std::path::PathBuf> {
    std::env::var_os("HOME").map(|h| vec![std::path::PathBuf::from(h).join("Library/Application Support/Steam")]).unwrap_or_default()
}

/// Epic manifests aren't scanned on macOS (games there are app bundles, not exes).
pub fn epic_manifest_dirs() -> Vec<std::path::PathBuf> {
    Vec::new()
}

/// Xbox app game folders (Windows only).
pub fn xbox_game_dirs() -> Vec<std::path::PathBuf> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hid_idle() {
        assert_eq!(parse_hid_idle("    | |     \"HIDIdleTime\" = 964010250000\n"), Some(964));
        assert_eq!(parse_hid_idle("nothing"), None);
    }

    #[test]
    fn idle_is_known() {
        assert!(idle_seconds().is_some());
    }
}
