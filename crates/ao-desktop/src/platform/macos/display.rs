//! Display modes / HDR / DDC brightness: not implemented on macOS yet (candidates:
//! `CGGetActiveDisplayList` + `CGDisplayCopyAllDisplayModes` / `CGDisplaySetDisplayMode` for refresh
//! rates; HDR and DDC/CI have no public API). The built-in panel's brightness stays on
//! `display_brightness()` (DisplayServices).

use crate::platform::DisplayInfo;
use ao_core::{ApiError, ApiResult};

pub fn displays() -> ApiResult<Vec<DisplayInfo>> {
    Err(ApiError::unsupported("display modes on macOS"))
}
pub fn set_display_refresh(_id: &str, _hz: u32) -> ApiResult<()> {
    Err(ApiError::unsupported("refresh rate changes on macOS"))
}
pub fn set_display_hdr(_id: &str, _on: bool) -> ApiResult<()> {
    Err(ApiError::unsupported("HDR switching on macOS"))
}
pub fn display_ddc_brightness(_id: &str) -> ApiResult<f32> {
    Err(ApiError::unsupported("DDC/CI on macOS"))
}
pub fn set_display_ddc_brightness(_id: &str, _value: f32) -> ApiResult<f32> {
    Err(ApiError::unsupported("DDC/CI on macOS"))
}
