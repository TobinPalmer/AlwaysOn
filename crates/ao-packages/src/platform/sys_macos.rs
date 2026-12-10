//! macOS: no restore points or driver store; free space via `df`.
use super::DriverDevice;
use std::time::Duration;

pub const RESTORE_POINTS: bool = false;
pub const DRIVER_ROLLBACK: bool = false;

pub async fn elevated() -> bool {
    false
}

pub async fn restore_point_create(_desc: &str) -> Result<(), String> {
    Err("restore points are a Windows feature".into())
}

pub async fn restore_point_last() -> Option<i64> {
    None
}

/// (mount, free bytes) of the root filesystem.
pub async fn disk_free() -> Option<(String, u64)> {
    let out = ao_core::cmd::run("/bin/df", &["-Pk", "/"], Duration::from_secs(20)).await;
    Some(("/".into(), super::parse_df(&out.stdout)?))
}

pub async fn winupdate_paused_until() -> Option<i64> {
    None
}

pub async fn driver_devices(_module: Option<&str>, _vendor: Option<&str>) -> Vec<DriverDevice> {
    vec![]
}

pub fn driver_delete_cmd(_inf: &str) -> Option<tokio::process::Command> {
    None
}

pub const WU_PAUSE: bool = false;

pub async fn winupdate_pause(_days: u32) -> Result<Option<i64>, String> {
    Err("Windows Update only exists on Windows".into())
}
