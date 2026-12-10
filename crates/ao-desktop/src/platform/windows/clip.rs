//! Clipboard change detection without opening the clipboard (so we never block other apps).
use windows::core::w;
use windows::Win32::System::DataExchange::{
    GetClipboardOwner, GetClipboardSequenceNumber, IsClipboardFormatAvailable, RegisterClipboardFormatW,
};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

/// Bumps on every clipboard change; cheap, needs no clipboard lock.
pub fn clipboard_seq() -> Option<u32> {
    Some(unsafe { GetClipboardSequenceNumber() })
}

/// True when the current content asked not to be monitored / kept in history (password managers
/// set these formats: KeePass, 1Password, Bitwarden, browsers for password fields…).
pub fn clipboard_private() -> bool {
    unsafe {
        [
            RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing")),
            RegisterClipboardFormatW(w!("Clipboard Viewer Ignore")),
            RegisterClipboardFormatW(w!("CanIncludeInClipboardHistory")),
        ]
        .into_iter()
        .any(|f| f != 0 && IsClipboardFormatAvailable(f).is_ok())
    }
}

/// Process that put the current content on the clipboard: the clipboard owner window's process,
/// else (owner-less `SetClipboardData` callers) the foreground window's process at copy time.
pub fn clipboard_owner_pid() -> Option<u32> {
    unsafe {
        let owner = GetClipboardOwner().ok().filter(|h| !h.is_invalid());
        let hwnd = owner.or_else(|| Some(GetForegroundWindow()).filter(|h| !h.is_invalid()))?;
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        (pid != 0).then_some(pid)
    }
}
