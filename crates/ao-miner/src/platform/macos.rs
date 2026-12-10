use std::time::Duration;

pub fn idle_seconds() -> Option<u64> {
    None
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
