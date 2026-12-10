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
pub fn capture_apps() -> ApiResult<Vec<String>> {
    nope("detecting apps using the mic")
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
/// Display modes / HDR / DDC: candidates are XRandR (`xrandr --rate`) and `ddcutil`; not wired up.
pub fn displays() -> ApiResult<Vec<DisplayInfo>> {
    nope("display modes")
}
pub fn set_display_refresh(_id: &str, _hz: u32) -> ApiResult<()> {
    nope("refresh rate changes")
}
pub fn set_display_hdr(_id: &str, _on: bool) -> ApiResult<()> {
    nope("HDR switching")
}
pub fn display_ddc_brightness(_id: &str) -> ApiResult<f32> {
    nope("DDC/CI")
}
pub fn set_display_ddc_brightness(_id: &str, _value: f32) -> ApiResult<f32> {
    nope("DDC/CI")
}
pub fn window_rect(_id: i64) -> ApiResult<WindowRect> {
    nope("windows")
}
pub fn set_window_rect(_id: i64, _r: &WindowRect) -> ApiResult<()> {
    nope("windows")
}

pub fn element_at(_x: i32, _y: i32) -> ApiResult<Option<UiElement>> {
    nope("UI element lookup")
}

// ------------------------------------------------------------------ PC sound (parec)

/// PulseAudio / PipeWire (pipewire-pulse) monitor source of the default sink, via `parec`.
pub fn loopback_supported() -> bool {
    !cfg!(target_os = "macos") && ao_core::cmd::which("parec")
}

struct Parec {
    child: std::process::Child,
    stopping: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl Drop for Parec {
    fn drop(&mut self) {
        self.stopping.store(true, std::sync::atomic::Ordering::SeqCst);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn loopback_open(mut sink: LoopbackSink, mut on_err: LoopbackError) -> ApiResult<(Box<dyn std::any::Any>, LoopbackFormat)> {
    use std::io::Read;
    use std::process::Stdio;
    if !loopback_supported() {
        return nope("PC sound capture (needs parec from PulseAudio / PipeWire)");
    }
    const RATE: u32 = 48_000;
    let mut c = ao_core::cmd::std_command("parec");
    c.args(["--device=@DEFAULT_MONITOR@", "--format=float32le", "--rate=48000", "--channels=2", "--latency-msec=20", "--raw"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = c.spawn().map_err(|e| ApiError::internal(format!("parec: {e}")))?;
    let mut out = child.stdout.take().ok_or_else(|| ApiError::internal("parec: no stdout"))?;
    let stopping = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop2 = stopping.clone();
    std::thread::Builder::new()
        .name("ao-parec".into())
        .spawn(move || {
            let mut buf = vec![0u8; 7680]; // 20 ms of 48 kHz stereo f32
            let mut have = 0usize;
            let mut samples = Vec::with_capacity(buf.len() / 4);
            loop {
                match out.read(&mut buf[have..]) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        have += n;
                        let whole = have / 4 * 4;
                        samples.clear();
                        samples.extend(buf[..whole].as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)));
                        sink(&samples);
                        buf.copy_within(whole..have, 0);
                        have -= whole;
                    }
                }
            }
            if !stop2.load(std::sync::atomic::Ordering::SeqCst) {
                on_err("parec stopped (no PulseAudio / PipeWire monitor source?)".into());
            }
        })
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let fmt = LoopbackFormat { rate: RATE, channels: 2, device: "Default output (monitor)".into() };
    Ok((Box::new(Parec { child, stopping }), fmt))
}
