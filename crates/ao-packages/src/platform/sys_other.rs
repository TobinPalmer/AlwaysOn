//! Other OSes: no restore points or driver store; nothing to report.
use super::DriverDevice;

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

pub async fn disk_free() -> Option<(String, u64)> {
    None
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
