//! OS abstraction. Every function here is **blocking** – call from `spawn_blocking` or a
//! dedicated thread. Windows and macOS (`macos/`) are real implementations; other platforms
//! return `ApiError::Unsupported` (see `other.rs`) so the UI hides those features.

use serde::Serialize;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use self::windows::*;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use self::macos::*;

#[cfg(not(any(windows, target_os = "macos")))]
mod other;
#[cfg(not(any(windows, target_os = "macos")))]
pub use other::*;

pub use crate::util::Frame;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct MediaState {
    pub title: String,
    pub artist: String,
    pub album: String,
    /// Friendly app name ("Spotify", "Chrome"…).
    pub app: String,
    /// Raw AppUserModelId of the source app.
    pub app_id: String,
    pub playing: bool,
    /// `playing|paused|stopped|changing|closed|opened`
    pub status: String,
    pub position_s: Option<f64>,
    pub duration_s: Option<f64>,
    pub can_play: bool,
    pub can_pause: bool,
    pub can_next: bool,
    pub can_previous: bool,
    pub can_seek: bool,
    #[serde(skip)]
    pub has_artwork: bool,
    /// Shuffle state; only present when the player lets us change it (GSMTC `IsShuffleEnabled`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shuffle: Option<bool>,
    /// `off|one|all`; only present when the player lets us change it (GSMTC `IsRepeatEnabled`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeat: Option<RepeatMode>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RepeatMode {
    Off,
    One,
    All,
}

impl RepeatMode {
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "off" | "none" => Some(Self::Off),
            "one" | "track" => Some(Self::One),
            "all" | "list" | "context" => Some(Self::All),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub enum MediaCmd {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    Seek(f64),
    Shuffle(bool),
    Repeat(RepeatMode),
}

/// Format of a PC-sound (loopback) capture: interleaved f32 frames at the device's own rate.
#[derive(Debug, Clone)]
pub struct LoopbackFormat {
    pub rate: u32,
    pub channels: u16,
    /// Output device being captured ("Speakers (Realtek(R) Audio)").
    pub device: String,
}

/// Called from the audio thread with interleaved f32 samples (keep it cheap).
pub type LoopbackSink = Box<dyn FnMut(&[f32]) + Send>;
/// Called once if the capture fails after it started (device removed, format change).
pub type LoopbackError = Box<dyn FnMut(String) + Send>;

/// A UI element's screen rectangle (virtual-desktop physical pixels) from UI Automation.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct UiElement {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub name: String,
    /// UIA control type, e.g. `button`, `edit`, `pane` (lowercase, without the `UIA_..ControlTypeId` noise).
    pub control: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
    pub default: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct AudioState {
    pub volume: f32,
    pub muted: bool,
    pub mic_muted: Option<bool>,
    pub mic_volume: Option<f32>,
    pub devices: Vec<AudioDevice>,
    pub inputs: Vec<AudioDevice>,
    pub can_switch: bool,
    /// Per-app sessions (Windows mixer): the default output's, plus apps routed elsewhere.
    pub sessions: Vec<AudioSession>,
}

/// One app's audio session (volume mixer entry). `id` is opaque and only valid while
/// the session lives; `volume` is the app's own 0..1 level, relative to the master.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AudioSession {
    pub id: String,
    pub name: String,
    /// Executable file name (`Spotify.exe`) or `system` for the system-sounds session.
    pub app: String,
    pub pid: u32,
    pub volume: f32,
    pub muted: bool,
    /// Per-app output device id (Windows "App volume and device preferences"); `None` = follows
    /// the default output.
    pub output: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Monitor {
    pub index: usize,
    pub name: String,
    /// Virtual-desktop pixel rect (physical pixels).
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct WindowInfo {
    pub id: i64,
    pub title: String,
    pub app: String,
    pub exe: String,
    pub pid: u32,
    pub focused: bool,
    pub minimized: bool,
    pub maximized: bool,
    pub icon_url: String,
}

#[derive(Debug, Clone, Copy)]
pub enum WindowAction {
    Focus,
    Close,
    Minimize,
    Maximize,
    Restore,
}

/// A window's restored ("normal") rectangle in virtual-desktop pixels, plus whether it's
/// maximized on top of that (Windows `WINDOWPLACEMENT`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
pub struct WindowRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    #[serde(default)]
    pub maximized: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CameraDevice {
    pub index: usize,
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CameraFormat {
    pub width: u32,
    pub height: u32,
    pub fps: f32,
    /// `mjpeg` = native passthrough, `raw` = converted + re-encoded.
    pub mode: &'static str,
    pub device: String,
}

/// An open camera. Dropping it MUST release the device (LED off).
pub trait CameraSource: Send {
    /// Next JPEG frame (blocks until the camera delivers one).
    fn read(&mut self) -> ao_core::ApiResult<Vec<u8>>;
    fn format(&self) -> CameraFormat;
}

pub trait ScreenCapturer: Send {
    fn capture(&mut self) -> ao_core::ApiResult<Frame>;
    fn monitor(&self) -> &Monitor;
}

/// What happened to an interactive toast (Send to PC).
#[derive(Debug, Clone, PartialEq)]
pub enum ToastEvent {
    /// Handed to the OS and notifications are enabled for the sender.
    Shown,
    /// Clicked: `args` = the button's / toast's arguments, `input` = the reply box text.
    Activated { args: String, input: Option<String> },
    /// Gone: `by_user` = swiped away / closed (not timed out into Action Center).
    Dismissed { by_user: bool },
}

pub type ToastCallback = std::sync::Arc<dyn Fn(ToastEvent) + Send + Sync>;

/// One active display output (GET /display `monitors[]`; brightness is filled in by display.rs).
#[derive(Debug, Clone, PartialEq)]
pub struct DisplayInfo {
    /// GDI device name without the `\\.\` prefix, e.g. `DISPLAY1`.
    pub id: String,
    pub name: String,
    pub internal: bool,
    pub primary: bool,
    pub width: u32,
    pub height: u32,
    pub hz: u32,
    /// Refresh rates offered at the current resolution + colour depth, ascending.
    pub modes: Vec<u32>,
    pub hdr_supported: bool,
    pub hdr: bool,
}
