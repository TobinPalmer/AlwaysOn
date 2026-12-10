//! Interactive notifications: not available. `UNUserNotificationCenter` needs a signed app
//! bundle with a notification entitlement and a delegate; the agent is a bare binary, so
//! `/notify` falls back to the plain notifier (osascript) and the reply / receipt caps are false.
use crate::platform::ToastCallback;
use ao_core::{ApiError, ApiResult};

pub fn toast_supported() -> bool {
    false
}

pub fn toast_show(_tag: &str, _xml: &str, _cb: ToastCallback) -> ApiResult<()> {
    Err(ApiError::unsupported("interactive notifications"))
}
