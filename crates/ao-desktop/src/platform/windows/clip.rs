//! Clipboard change detection without opening the clipboard (so we never block other apps).
use windows::core::w;
use windows::Win32::System::DataExchange::{GetClipboardSequenceNumber, IsClipboardFormatAvailable, RegisterClipboardFormatW};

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
