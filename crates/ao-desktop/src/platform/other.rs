//! Non-Windows platforms (Linux dev build, macOS port): everything reports `Unsupported`.
//! A macOS port would replace these with MediaRemote / CoreAudio / ScreenCaptureKit /
//! AVFoundation implementations behind `#[cfg(target_os = "macos")]`.

use super::*;
use ao_core::{ApiError, ApiResult};

fn nope<T>(what: &str) -> ApiResult<T> {
    Err(ApiError::unsupported(what.to_string()))
}

pub fn init_process() {}

pub fn media_state() -> ApiResult<Option<MediaState>> {
    nope("media")
}
pub fn media_artwork() -> ApiResult<Option<(Vec<u8>, String)>> {
    nope("media")
}
pub fn media_command(_c: MediaCmd) -> ApiResult<()> {
    nope("media")
}

pub fn audio_state() -> ApiResult<AudioState> {
    nope("audio")
}
pub fn set_volume(_v: f32) -> ApiResult<()> {
    nope("audio")
}
pub fn set_mute(_m: bool) -> ApiResult<()> {
    nope("audio")
}
pub fn set_mic_mute(_m: bool) -> ApiResult<()> {
    nope("audio")
}
pub fn set_default_output(_id: &str) -> ApiResult<()> {
    nope("audio")
}
pub fn set_session(_id: &str, _volume: Option<f32>, _muted: Option<bool>) -> ApiResult<AudioSession> {
    nope("audio sessions")
}
pub fn app_output_supported() -> bool {
    false
}
pub fn set_app_output(_pid: u32, _device: Option<&str>) -> ApiResult<()> {
    nope("per-app output devices")
}

pub fn monitors() -> ApiResult<Vec<Monitor>> {
    nope("screen")
}
pub fn screen_capturer(_monitor: usize) -> ApiResult<Box<dyn ScreenCapturer>> {
    nope("screen")
}
pub fn set_cursor_pos(_x: i32, _y: i32) -> ApiResult<()> {
    nope("input")
}

pub fn list_windows() -> ApiResult<Vec<WindowInfo>> {
    nope("windows")
}
pub fn window_action(_id: i64, _a: WindowAction) -> ApiResult<()> {
    nope("windows")
}
pub fn icon_png(_parsing_name: &str, _size: i32) -> ApiResult<Vec<u8>> {
    nope("icons")
}
pub fn exe_for_pid(_pid: u32) -> Option<String> {
    None
}

pub fn camera_devices() -> ApiResult<Vec<CameraDevice>> {
    nope("camera")
}
pub fn camera_open(_device: Option<&str>, _w: u32, _h: u32, _fps: u32) -> ApiResult<Box<dyn CameraSource>> {
    nope("camera")
}

/// No cheap change counter here: the clipboard watcher compares content instead.
pub fn clipboard_seq() -> Option<u32> {
    None
}
pub fn clipboard_private() -> bool {
    false
}
/// No portable way to learn which app owns the clipboard (X11/Wayland selections).
pub fn clipboard_owner_pid() -> Option<u32> {
    None
}
pub fn flash_windows() -> ApiResult<usize> {
    nope("window flashing")
}
/// D-Bus notification actions need a session main loop per toast; not wired up.
pub fn toast_supported() -> bool {
    false
}
pub fn toast_show(_tag: &str, _xml: &str, _cb: ToastCallback) -> ApiResult<()> {
    nope("interactive notifications")
}
pub fn window_rect(_id: i64) -> ApiResult<WindowRect> {
    nope("windows")
}
pub fn set_window_rect(_id: i64, _r: &WindowRect) -> ApiResult<()> {
    nope("windows")
}
