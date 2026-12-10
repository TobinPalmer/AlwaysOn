//! Platforms without a VPN / Bluetooth backend yet.
use super::BtNode;
use ao_core::ApiError;
use serde_json::Value;

pub async fn vpn_status() -> Result<Value, ApiError> {
    Err(ApiError::unsupported("VPN status is not implemented on this OS"))
}
pub async fn vpn_connect(_name: Option<&str>) -> Result<Value, ApiError> {
    Err(ApiError::unsupported("VPN control is not implemented on this OS"))
}
pub async fn vpn_disconnect(_name: Option<&str>) -> Result<Value, ApiError> {
    Err(ApiError::unsupported("VPN control is not implemented on this OS"))
}
pub async fn vpn_open_app() -> Result<Value, ApiError> {
    Err(ApiError::unsupported("VPN control is not implemented on this OS"))
}
pub async fn bt_nodes() -> Result<Vec<BtNode>, ApiError> {
    Err(ApiError::unsupported("Bluetooth is not implemented on this OS"))
}
pub fn bt_can_connect() -> bool {
    false
}
pub async fn bt_connect(_address: &str, _on: bool) -> Result<(), ApiError> {
    Err(ApiError::unsupported("Bluetooth connect is not implemented on this OS"))
}
pub fn airpods_status() -> Option<Value> {
    None
}
pub fn airpods_helper_default() -> Option<std::path::PathBuf> {
    None
}
pub async fn ensure_airpods_helper(_exe: &std::path::Path) {}
pub async fn game_running(_patterns: &[String]) -> Option<String> {
    None
}
pub fn ipvanish_dir() -> Option<std::path::PathBuf> {
    None
}
pub async fn ping_raw(_host: &str) -> String {
    String::new()
}
