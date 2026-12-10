//! macOS implementation.
//!
//! * camera + microphone: AVFoundation (`AVCaptureSession`) – the system camera / mic privacy
//!   indicators (green / orange dot) are shown whenever a device is open, never suppressed;
//! * screen: ScreenCaptureKit (`SCStream`), monitors + cursor via CoreGraphics;
//! * windows: CoreGraphics window list + Accessibility (AX) for state and actions;
//! * audio: CoreAudio HAL properties (master volume / mute / default devices);
//! * media: Spotify / Music via AppleScript (MediaRemote's now-playing API is private and
//!   entitlement-gated since macOS 15.4), with MediaRemote command fallback for transport;
//! * clipboard: `NSPasteboard.changeCount` + concealed/transient type markers.
//!
//! Permissions (TCC): Screen Recording, Accessibility, Camera, Microphone and Automation
//! (Spotify / Music) are requested by the OS on first use. Without them the matching calls
//! return a descriptive error rather than crashing.

mod audio;
mod capture;
mod clip;
mod display;
mod media;
mod screen;
mod toast;
mod windows;

pub use audio::*;
pub use capture::*;
pub use clip::*;
pub use display::*;
pub use media::*;
pub use screen::*;
pub use toast::*;
pub use windows::*;

use std::io::Read;
use std::time::{Duration, Instant};

pub fn init_process() {
    // Connect to the window server once, up front, so CoreGraphics calls made later from
    // worker threads don't pay the connection cost (and fail early if there's no GUI session).
    let _ = objc2_core_graphics::CGMainDisplayID();
}

/// PC-sound capture needs ScreenCaptureKit audio (`SCStreamConfiguration.capturesAudio`),
/// which isn't wired up yet: cap `screen_audio` stays false.
pub fn loopback_supported() -> bool {
    false
}

pub fn loopback_open(_sink: crate::platform::LoopbackSink, _on_err: crate::platform::LoopbackError) -> ao_core::ApiResult<(Box<dyn std::any::Any>, crate::platform::LoopbackFormat)> {
    Err(ao_core::ApiError::unsupported("PC sound capture on macOS (needs ScreenCaptureKit audio)"))
}

/// UI element under a screen point. Not implemented (candidate: `AXUIElementCopyElementAtPosition`
/// on the system-wide AX element + `kAXPositionAttribute` / `kAXSizeAttribute`); vision
/// click proposals fall back to the model's own `bounds`.
pub fn element_at(_x: i32, _y: i32) -> ao_core::ApiResult<Option<crate::platform::UiElement>> {
    Err(ao_core::ApiError::unsupported("UI element lookup on macOS"))
}

/// Blocking: run `prog args…`, killing it after `timeout`. Returns `(success, stdout, stderr)`.
pub(crate) fn run_timeout(prog: &str, args: &[&str], timeout: Duration) -> Option<(bool, Vec<u8>, String)> {
    let mut c = ao_core::cmd::std_command(prog);
    c.args(args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let mut child = c.spawn().ok()?;
    let mut out = child.stdout.take()?;
    let mut err = child.stderr.take()?;
    let reader = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = out.read_to_end(&mut b);
        b
    });
    let err_reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = err.read_to_string(&mut s);
        s
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if start.elapsed() < timeout => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let stdout = reader.join().unwrap_or_default();
    let stderr = err_reader.join().unwrap_or_default();
    Some((status.map(|s| s.success()).unwrap_or(false), stdout, stderr))
}

/// Process names (`p_comm`, max 16 bytes) of all running processes. Cheap: one sysctl-style
/// call per pid, no subprocess.
pub(crate) fn process_names() -> Vec<String> {
    unsafe {
        let n = libc::proc_listallpids(std::ptr::null_mut(), 0);
        if n <= 0 {
            return Vec::new();
        }
        let mut pids = vec![0i32; n as usize + 64];
        let n = libc::proc_listallpids(pids.as_mut_ptr().cast(), (pids.len() * std::mem::size_of::<i32>()) as i32);
        if n <= 0 {
            return Vec::new();
        }
        pids.truncate(n as usize);
        let mut buf = [0u8; 64];
        pids.iter()
            .filter_map(|&pid| {
                let len = libc::proc_name(pid, buf.as_mut_ptr().cast(), buf.len() as u32);
                (len > 0).then(|| String::from_utf8_lossy(&buf[..len as usize]).into_owned())
            })
            .collect()
    }
}

/// Executable path of a process.
pub(crate) fn pid_path(pid: u32) -> Option<String> {
    let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let len = unsafe { libc::proc_pidpath(pid as i32, buf.as_mut_ptr().cast(), buf.len() as u32) };
    (len > 0).then(|| String::from_utf8_lossy(&buf[..len as usize]).into_owned())
}

/// `/Applications/Foo.app/Contents/MacOS/foo` → `/Applications/Foo.app` (outermost bundle
/// containing the executable, so helper apps map to their parent app's icon).
pub(crate) fn bundle_of(path: &str) -> Option<&str> {
    let i = path.find(".app/").or_else(|| path.ends_with(".app").then(|| path.len() - 4))?;
    Some(&path[..i + 4])
}

/// Friendly app name from an executable / bundle path.
pub(crate) fn app_name(path: &str) -> String {
    let p = bundle_of(path).unwrap_or(path);
    let file = p.rsplit('/').next().unwrap_or(p);
    file.strip_suffix(".app").unwrap_or(file).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundle_paths() {
        assert_eq!(bundle_of("/Applications/Safari.app/Contents/MacOS/Safari"), Some("/Applications/Safari.app"));
        assert_eq!(
            bundle_of("/Applications/Google Chrome.app/Contents/Frameworks/X.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper"),
            Some("/Applications/Google Chrome.app")
        );
        assert_eq!(bundle_of("/Applications/Music.app"), Some("/Applications/Music.app"));
        assert_eq!(bundle_of("/usr/bin/ssh"), None);
        assert_eq!(app_name("/System/Applications/Music.app/Contents/MacOS/Music"), "Music");
        assert_eq!(app_name("/usr/local/bin/alacritty"), "alacritty");
    }

    #[test]
    fn processes_and_paths() {
        let me = std::process::id();
        let p = pid_path(me).expect("own path");
        assert!(p.starts_with('/'));
        assert!(!process_names().is_empty());
        let r = run_timeout("/bin/echo", &["hi"], Duration::from_secs(5)).unwrap();
        assert!(r.0);
        assert_eq!(String::from_utf8_lossy(&r.1).trim(), "hi");
        let r = run_timeout("/bin/sleep", &["5"], Duration::from_millis(200)).unwrap();
        assert!(!r.0);
    }
}
