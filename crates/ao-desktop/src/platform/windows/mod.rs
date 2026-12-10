//! Windows implementation (WinRT + Win32 via the `windows` crate).

mod audio;
mod camera;
mod clip;
mod display;
mod loopback;
mod media;
mod screen;
mod shell;
mod toast;
mod uia;
mod win;

pub use audio::*;
pub use camera::*;
pub use clip::*;
pub use display::*;
pub use loopback::*;
pub use media::*;
pub use screen::*;
pub use shell::*;
pub use toast::*;
pub use uia::*;
pub use win::*;

use ao_core::{ApiError, ApiResult};
use std::cell::Cell;

thread_local!(static COM_INIT: Cell<bool> = const { Cell::new(false) });

/// Initialise COM (MTA) on the current thread once. Safe to call repeatedly.
pub(crate) fn com() {
    COM_INIT.with(|c| {
        if !c.get() {
            unsafe {
                let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED);
            }
            c.set(true);
        }
    });
}

pub(crate) trait WinRes<T> {
    fn ae(self) -> ApiResult<T>;
}

impl<T> WinRes<T> for windows::core::Result<T> {
    fn ae(self) -> ApiResult<T> {
        self.map_err(|e| ApiError::internal(format!("windows: {} ({:#x})", e.message(), e.code().0)))
    }
}

pub(crate) fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Read and free a CoTaskMem-allocated wide string.
pub(crate) unsafe fn take_pwstr(p: windows::core::PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    let s = p.to_string().unwrap_or_default();
    windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const _));
    s
}

/// Per-monitor DPI awareness so capture/cursor coordinates are physical pixels.
pub fn init_process() {
    use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

pub(crate) fn thread_dpi_aware() {
    use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
    unsafe {
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}
